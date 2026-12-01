import { assertAutomaticWork } from "../../domain/work/manualWork.ts";
import type { RunnerDatabase } from "../database.ts";
import { getIssue, type Issue } from "./issues.ts";
import { integerInput, normalizeSourceSessionID, VALID_ISSUE_STATUSES } from "./issueCreate.ts";
import { normalizeMcpCapabilityList } from "../../mcp/policy.ts";
import { normalizeSkillIntentList } from "../../skills/intents.ts";
import { getProject, ProjectNotFoundError } from "./projects.ts";
import { cleanString } from "../../util/values.ts";
import { normalizeIdentifier } from "./projectUtils.ts";
import { bt } from "../../i18n/text.ts";

export type UpdateIssueInput = Partial<Record<keyof NormalizedIssuePatch, unknown>> & {
  depends_on_issue_ids?: unknown;
};

export type NormalizedIssuePatch = {
  id: number;
  agent_profile_id: string;
  auto_retry_next_at: string;
  auto_retry_reason: string;
  codex_thread_id: string;
  codex_turn_id: string;
  description: string;
  error: string;
  issue_log_mode: "debug" | "normal";
  priority: number;
  project_id: string;
  recommended_mcp_capabilities: string;
  recommended_skill_intents: string;
  required_mcp_capabilities: string;
  required_skill_intents: string;
  service_tier: string;
  source_excerpt: string;
  source_session_id: string;
  source_turn_id: string;
  status: string;
  title: string;
};

export const PATCH_FIELDS = [
  "project_id",
  "title",
  "description",
  "status",
  "priority",
  "required_skill_intents",
  "recommended_skill_intents",
  "required_mcp_capabilities",
  "recommended_mcp_capabilities",
  "service_tier",
  "error",
  "issue_log_mode",
  "source_session_id",
  "source_turn_id",
  "source_excerpt",
  "agent_profile_id",
  "codex_thread_id",
  "codex_turn_id",
  "auto_retry_next_at",
  "auto_retry_reason"
] as const satisfies ReadonlyArray<keyof NormalizedIssuePatch>;

export function normalizeIssuePatch(input: UpdateIssueInput): Partial<NormalizedIssuePatch> {
  const patch: Partial<NormalizedIssuePatch> = {};
  for (const field of PATCH_FIELDS) {
    if (!hasPatchValue(input, field)) continue;
    patch[field] = normalizePatchField(field, input[field]) as never;
  }
  return patch;
}

function normalizePatchField(field: keyof NormalizedIssuePatch, value: unknown): string | number {
  switch (field) {
    case "agent_profile_id":
      return normalizeIdentifier(value);
    case "priority":
      return integerInput(value);
    case "required_skill_intents":
    case "recommended_skill_intents":
      return normalizeSkillIntentList(value);
    case "required_mcp_capabilities":
    case "recommended_mcp_capabilities":
      return normalizeMcpCapabilityList(value);
    case "source_session_id":
      return normalizeSourceSessionID(value);
    case "issue_log_mode":
      return normalizeIssueLogMode(value);
    default:
      return cleanString(value);
  }
}

export function validateIssuePatch(
  db: RunnerDatabase,
  current: Issue,
  patch: Partial<NormalizedIssuePatch>,
  issue: NormalizedIssuePatch
): void {
  if (Object.hasOwn(patch, "project_id")) {
    if (current.status !== "triage") throw new Error(bt("b.db.repositories.issueUpdatePatch.1"));
    if (issue.project_id === "" || !getProject(db, issue.project_id)) throw new ProjectNotFoundError();
    if (issue.project_id !== current.project_id && issueHasStructuralRelations(db, current.id)) {
      throw new Error(bt("b.db.repositories.issueUpdatePatch.2"));
    }
  }
  if (Object.hasOwn(patch, "status") && current.status === "in_progress" && issue.status === "todo") {
    throw new Error(bt("b.db.repositories.issueUpdatePatch.3"));
  }
  if (issue.status === "todo" && (current.status !== "todo" || current.title !== issue.title || current.description !== issue.description)) assertAutomaticWork(issue);
  if (!VALID_ISSUE_STATUSES.has(issue.status)) throw new Error(bt("b.db.repositories.issueUpdatePatch.4"));
  if (issue.issue_log_mode !== "normal" && issue.issue_log_mode !== "debug") {
    throw new Error(bt("b.db.repositories.issueUpdatePatch.5"));
  }
  if (issue.title === "") throw new Error(bt("b.db.repositories.issueUpdatePatch.6"));
}

function issueHasStructuralRelations(db: RunnerDatabase, issueID: number): boolean {
  const workID = `xw:work:issues:${issueID}`;
  const row = db.sqlite.query<{ count: number }, [string, string]>(`
    select count(*) as count from work_relations
    where source_work_id=? or target_work_id=?
  `).get(workID, workID);
  return (row?.count ?? 0) > 0;
}

export function issueToPatchShape(issue: Issue): NormalizedIssuePatch {
  return {
    id: issue.id,
    project_id: issue.project_id,
    title: issue.title,
    description: issue.description,
    status: issue.status,
    priority: issue.priority,
    required_skill_intents: issue.required_skill_intents,
    recommended_skill_intents: issue.recommended_skill_intents,
    required_mcp_capabilities: issue.required_mcp_capabilities,
    recommended_mcp_capabilities: issue.recommended_mcp_capabilities,
    service_tier: issue.service_tier,
    error: issue.error,
    issue_log_mode: issue.issue_log_mode,
    source_session_id: issue.source_session_id,
    source_turn_id: issue.source_turn_id,
    source_excerpt: issue.source_excerpt,
    agent_profile_id: issue.agent_profile_id,
    codex_thread_id: issue.codex_thread_id,
    codex_turn_id: issue.codex_turn_id,
    auto_retry_next_at: issue.auto_retry_next_at,
    auto_retry_reason: issue.auto_retry_reason
  };
}

function normalizeIssueLogMode(value: unknown): "debug" | "normal" {
  const mode = cleanString(value);
  if (mode === "normal" || mode === "debug") return mode;
  throw new Error(bt("b.db.repositories.issueUpdatePatch.5"));
}

export function mustGetIssue(db: RunnerDatabase, id: number): Issue {
  const issue = getIssue(db, id);
  if (!issue) throw new Error("updated issue missing");
  return issue;
}

function hasPatchValue(input: UpdateIssueInput, key: keyof NormalizedIssuePatch): boolean {
  return Object.hasOwn(input, key) && input[key] !== null && input[key] !== undefined;
}
