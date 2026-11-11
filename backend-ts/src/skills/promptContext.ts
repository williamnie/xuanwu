import type { RunnerDatabase } from "../db/database.ts";
import { createPiActionEvent, getPiDelegation } from "../db/repositories/pi.ts";
import { getIssue } from "../db/repositories/issues.ts";
import type { Project } from "../db/repositories/projects.ts";
import type { PiGatePolicy } from "../pi/actions/actionGate.ts";
import { formatUntrustedContent } from "../security/promptInjectionDefense.ts";
import { mergeSkillIntents, parseSkillIntentList, parseSkillPolicy } from "./intents.ts";
import { listSkillRegistry, type SkillMetadata } from "./registry.ts";
import { jevAvailableForContext } from "./jev/policy.ts";
import { JEV_SKILL_ID } from "./jev/config.ts";
import { libraryRegistryOptions, managedSkillPolicy } from "./libraryContext.ts";
import { visibleManagedSkills } from "./managedStore.ts";
import { dirname } from "node:path";
import { cleanString } from "../util/values.ts";

type SkillPromptContextInput = {
  authorization?: PiGatePolicy;
  /** 运行时提示词用途；只有对话与项目管理周期注入技能摘要，分拣、简报、通知等一律不注入（TD-8 B3）。 */
  promptProfile?: string;
  /** 当前任务文本（可选），用于按触发规则给技能排序。 */
  query?: string;
  conversationID?: string;
  delegationID?: string;
  heartbeatID?: string;
  issueID?: number;
  project?: Project;
  source?: string;
};

type SkillPromptContext = {
  audit: SkillPromptContextAudit;
  promptSection: string;
};

type SkillPromptContextAudit = {
  authorization_sources: string[];
  /** 已授权且能找到的全部技能；skill_use 以此为准。 */
  authorized_skill_ids: string[];
  conversation_id: string;
  delegation_id: string;
  heartbeat_id: string;
  injected_skill_ids: string[];
  injected_skills: SkillPromptSummary[];
  issue_id: number;
  /** 已授权但因上限没有注入提示词的技能数，靠 skill_library_list 按需查。 */
  omitted_skill_count: number;
  missing_skill_intents: string[];
  project_id: string;
  requested_skill_intents: string[];
  unauthorized_skill_intents: string[];
};

type AllowSource = { ids: string[]; name: string };

/** TD-8 B3：对话最多注入的技能摘要数。 */
export const MAX_INJECTED_SKILLS = 5;
const INJECTING_PROFILES = new Set(["chat", "manager_cycle"]);
type SkillPromptSummary = Pick<SkillMetadata,
  "allowed_roles" | "description" | "disable_model_invocation" | "id" | "name" | "risk_level" | "source_path" | "summary" | "trigger_rules"
>;

export function buildSkillPromptContext(db: RunnerDatabase, input: SkillPromptContextInput): SkillPromptContext {
  const issue = scopedIssue(db, input);
  const allowSources = skillAllowSources(db, input);
  const requested = requestedSkillIntents(input.project, issue);
  const fallback = mergeSkillIntents(...allowSources.map((source) => source.ids));
  const managed = managedSkillPolicy(db, input.project?.id);
  const candidates = mergeSkillIntents(requested.length > 0 ? requested : fallback, managed.enabled);
  const filtered = filterUnauthorized(candidates, allowSources.length ? allowSources : [{ name: "installed-skills", ids: managed.enabled }]);
  filtered.authorized = filtered.authorized.filter(id => !managed.disabled.includes(id));
  const registry = new Map(listSkillRegistry(libraryRegistryOptions(db, input.project)).map(skill => [skill.id, skill]));
  const optionalJev = jevAvailableForContext(db, { ...input, projectID: input.project?.id });
  const ids = [...new Set([...filtered.authorized.filter(id => id !== JEV_SKILL_ID || optionalJev), ...(optionalJev ? [JEV_SKILL_ID] : [])])];
  const authorized = ids.flatMap((id) => registry.get(id) ?? []);
  const injected = selectInjectedSkills(authorized, input, requested, optionalJev);
  const audit = promptContextAudit(input, issue?.id ?? 0, requested, allowSources, filtered, authorized, injected);
  if (optionalJev && registry.has(JEV_SKILL_ID)) {
    audit.authorization_sources.push("optionalSkills.jev-assist");
    audit.unauthorized_skill_intents = audit.unauthorized_skill_intents.filter(id => id !== JEV_SKILL_ID);
  }
  return { audit, promptSection: formatPromptSection(audit) };
}

export function recordSkillPromptContextAudit(
  db: RunnerDatabase,
  input: SkillPromptContextInput,
  audit: SkillPromptContextAudit
): void {
  if (!shouldAudit(audit)) return;
  createPiActionEvent(db, {
    action_id: `skill-prompt-context:${audit.conversation_id || audit.heartbeat_id || crypto.randomUUID()}`,
    actor: "pi_runtime",
    conversation_id: audit.conversation_id,
    delegation_id: audit.delegation_id,
    event_type: "skill_prompt_context_injected",
    heartbeat_id: audit.heartbeat_id,
    issue_id: audit.issue_id,
    payload_json: JSON.stringify(auditPayload(audit)),
    project_id: audit.project_id,
    reason: "injected restricted skill metadata into PI prompt"
  });
}

function shouldAudit(audit: SkillPromptContextAudit): boolean {
  return audit.injected_skill_ids.length > 0 ||
    audit.requested_skill_intents.length > 0 ||
    audit.unauthorized_skill_intents.length > 0 ||
    audit.missing_skill_intents.length > 0;
}

function requestedSkillIntents(project: Project | undefined, issue: ReturnType<typeof getIssue>): string[] {
  const policy = parseSkillPolicy(project?.default_skill_policy);
  return mergeSkillIntents(
    policy.required,
    policy.recommended,
    issue?.required_skill_intents,
    issue?.recommended_skill_intents
  );
}

function skillAllowSources(db: RunnerDatabase, input: SkillPromptContextInput): AllowSource[] {
  // 项目级显式启用本身是该项目的技能授权；运行时/委派上限仍单独求交集。
  const projectEnabled = visibleManagedSkills(dirname(db.path), input.project?.id)
    .filter(item => item.scope === "project" && item.enabled).map(item => item.id);
  const projectAllowed = parseSkillPolicy(input.project?.default_skill_policy).allowed ?? [];
  return [
    { name: "project.default_skill_policy.allowed", ids: projectAllowed.length ? mergeSkillIntents(projectAllowed, projectEnabled) : [] },
    { name: "runtime.authorization.allowedSkillIntents", ids: runtimeAllowedSkills(input.authorization) },
    { name: "delegation.allowed_skill_intents", ids: delegationAllowedSkills(db, input.delegationID) }
  ].filter((source) => source.ids.length > 0);
}

function runtimeAllowedSkills(policy: PiGatePolicy | undefined): string[] {
  return mergeSkillIntents(policy?.allowedSkillIntents, policy?.allowed_skill_intents);
}

function delegationAllowedSkills(db: RunnerDatabase, id: string | undefined): string[] {
  const delegationID = cleanString(id);
  if (delegationID === "") return [];
  return parseSkillIntentList(getPiDelegation(db, delegationID)?.allowed_skill_intents_json);
}

/**
 * 从已授权技能里挑出注入提示词的少数几个：显式请求的 intent 在前（按请求顺序），其次可选的 Jev，
 * 再按与当前任务文本的触发词匹配度，最后按 id。disable-model-invocation 的技能不进提示词。
 */
function selectInjectedSkills(authorized: SkillMetadata[], input: SkillPromptContextInput, requested: string[], optionalJev: boolean): SkillMetadata[] {
  if (input.promptProfile !== undefined && !INJECTING_PROFILES.has(input.promptProfile)) return [];
  const terms = queryTerms(input.query);
  const rank = (skill: SkillMetadata) => {
    const index = requested.indexOf(skill.id);
    if (index >= 0) return index;
    if (optionalJev && skill.id === JEV_SKILL_ID) return requested.length;
    return requested.length + 1;
  };
  return authorized.filter(skill => !skill.disable_model_invocation)
    .map(skill => ({ skill, rank: rank(skill), score: triggerScore(skill, terms) }))
    .sort((left, right) => left.rank - right.rank || right.score - left.score || left.skill.id.localeCompare(right.skill.id))
    .slice(0, MAX_INJECTED_SKILLS)
    .map(item => item.skill);
}

function queryTerms(query: string | undefined): string[] {
  return cleanString(query).toLowerCase().split(/[^\p{L}\p{N}_:-]+/u).filter(term => term.length >= 2);
}

function triggerScore(skill: SkillMetadata, terms: string[]): number {
  if (terms.length === 0) return 0;
  const haystack = `${skill.id} ${skill.name} ${skill.trigger_rules}`.toLowerCase();
  return new Set(terms.filter(term => haystack.includes(term))).size;
}

function filterUnauthorized(candidates: string[], sources: AllowSource[]) {
  if (sources.length === 0) return { authorized: [], unauthorized: candidates };
  const allowedSets = sources.map((source) => new Set(source.ids));
  const authorized = candidates.filter((id) => allowedSets.every((allowed) => allowed.has(id)));
  return { authorized, unauthorized: candidates.filter((id) => !authorized.includes(id)) };
}

function promptContextAudit(
  input: SkillPromptContextInput,
  issueID: number,
  requested: string[],
  allowSources: AllowSource[],
  filtered: ReturnType<typeof filterUnauthorized>,
  authorized: SkillMetadata[],
  injected: SkillMetadata[]
): SkillPromptContextAudit {
  const authorizedIDs = authorized.map((skill) => skill.id);
  const injectedIDs = injected.map((skill) => skill.id);
  return {
    authorization_sources: allowSources.map((source) => source.name),
    authorized_skill_ids: authorizedIDs,
    conversation_id: cleanString(input.conversationID),
    delegation_id: cleanString(input.delegationID),
    heartbeat_id: cleanString(input.heartbeatID),
    injected_skill_ids: injectedIDs,
    injected_skills: injected.map(skillPromptSummary),
    issue_id: issueID,
    missing_skill_intents: filtered.authorized.filter((id) => !authorizedIDs.includes(id)),
    omitted_skill_count: authorizedIDs.length - injectedIDs.length,
    project_id: input.project?.id ?? "",
    requested_skill_intents: requested,
    unauthorized_skill_intents: filtered.unauthorized
  };
}

function formatPromptSection(audit: SkillPromptContextAudit): string {
  return [
    "Relevant Skill Metadata:",
    formatUntrustedContent(audit.injected_skills.filter(skill => !skill.disable_model_invocation), "skill"),
    "Skill metadata policy: only project/issue/delegation-authorized skill summaries above are visible in this prompt.",
    "Authorized injected skill ids:",
    JSON.stringify(audit.injected_skill_ids),
    "Load skills via skill_use(id); read cannot open skill paths.",
    ...(audit.omitted_skill_count > 0
      ? [`${audit.omitted_skill_count} more authorized skills are not listed here; call skill_library_list to find one, then skill_use to load it.`]
      : [])
  ].join("\n");
}

function auditPayload(audit: SkillPromptContextAudit): Record<string, unknown> {
  return {
    authorization_sources: audit.authorization_sources,
    authorized_skill_ids: audit.authorized_skill_ids,
    injected_skill_ids: audit.injected_skill_ids,
    injected_skill_summaries: audit.injected_skills.map((skill) => ({
      id: skill.id,
      risk_level: skill.risk_level,
      summary: truncate(skill.summary)
    })),
    missing_skill_intents: audit.missing_skill_intents,
    omitted_skill_count: audit.omitted_skill_count,
    requested_skill_intents: audit.requested_skill_intents,
    scope: {
      conversation_id: audit.conversation_id,
      delegation_id: audit.delegation_id,
      heartbeat_id: audit.heartbeat_id,
      issue_id: audit.issue_id,
      project_id: audit.project_id
    },
    unauthorized_skill_intents: audit.unauthorized_skill_intents
  };
}

function scopedIssue(db: RunnerDatabase, input: SkillPromptContextInput) {
  if (!Number.isSafeInteger(input.issueID) || (input.issueID ?? 0) <= 0) return null;
  const issue = getIssue(db, input.issueID ?? 0);
  if (!issue || (input.project?.id && issue.project_id !== input.project.id)) return null;
  return issue;
}

function skillPromptSummary(skill: SkillMetadata): SkillPromptSummary {
  return {
    allowed_roles: skill.allowed_roles,
    description: skill.description,
    disable_model_invocation: skill.disable_model_invocation,
    id: skill.id,
    name: skill.name,
    risk_level: skill.risk_level,
    source_path: skill.source_path,
    summary: skill.summary,
    trigger_rules: skill.trigger_rules
  };
}

function truncate(value: string): string {
  return value.length > 180 ? `${value.slice(0, 177)}...` : value;
}
