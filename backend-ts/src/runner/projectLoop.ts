import { withAwaitedIssueContext } from "../domain/work/awaitedIssueContext.ts";
import { type ExecutorProvider, type ExecutorProviderId, type ProviderRunResult, isExecutorProviderId, asProviderId, isProviderInterruptedError } from "../providers/types.ts";
import type { EventBus } from "../events/bus.ts";
import type { RunnerDatabase } from "../db/database.ts";
import { type Issue, getIssue, listIssueRuns } from "../db/repositories/issues.ts";
import { resolveExecutorSelection, type AgentRecommendation } from "../pi/runtime/agentOrchestration.ts";
import { type Project, getProject } from "../db/repositories/projects.ts";
import { issueTimestamp } from "../db/repositories/issueCreate.ts";
import { evaluateQueueCandidate, providerAvailability } from "./queueEligibility.ts";
import { dispatchReviewPromptSection, dispatchReviewPending } from "../domain/work/dispatchReview.ts";
import { withThreadFollowupContext } from "../domain/work/threadFollowups.ts";
import { NODE_SKILL_ROOT_TOKEN } from "../nodes/protocol.ts";
import { isRemoteProjectCwd } from "../nodes/projectLocation.ts";
import { issueExecutionContext } from "../domain/work/issueExecutionAuthority.ts";
import { dirname } from "node:path";
import { currentSkillRevision, revisionPath, visibleManagedSkills } from "../skills/managedStore.ts";
import { libraryRegistryOptions, managedSkillPolicy } from "../skills/libraryContext.ts";
import { listSkillRegistry } from "../skills/registry.ts";
import { mergeSkillIntents, parseSkillPolicy } from "../skills/intents.ts";
import { publicMcpRegistry } from "../mcp/registry.ts";
import { parseMcpPolicy } from "../mcp/policy.ts";
import { githubWorkExecutionContext } from "../integrations/github/issueWorkflow.ts";
import { listIssueEvents } from "../db/repositories/issueEvents.ts";
import { neutralize } from "../pi/inbox/triageContext.ts";
import { ISSUE_SOURCE_HEADING_PATTERN } from "../pi/inbox/issueSourceText.ts";
import { optionalDate } from "./issueWatchdog.ts";
import { providersForProjectCwd } from "../nodes/remoteExecution.ts";
import { cleanString } from "../util/values.ts";
import { refreshSafeWorkspaceWaits } from "../domain/review/workspaceWait.ts";
import { prepareReservedIssueRun } from "../domain/run/runPreparation.ts";
import { reconcileProviderOutcome } from "./providerOutcome.ts";
import { logIssueRunError } from "../observability/issueRunDiagnostics.ts";
import { issuePromptImages } from "./issuePromptImages.ts";
import { stageCachedIssueAttachmentsToWorkspace } from "../pi/inbox/attachmentPrefetch.ts";
import { runIssueWithProvider } from "./providerRuntime.ts";
import { reserveNextIssue, peekNextReadyIssue, peekNextTodoIssue } from "../db/repositories/issueQueue.ts";

export type ProjectLoopInput = {
  bus?: Pick<EventBus, "publish">;
  database: RunnerDatabase;
  now?: Date | string;
  onProjectSlotReleased?: (projectID: string) => void;
  projectId: string;
  providers: Partial<Record<ExecutorProviderId, ExecutorProvider>>;
};

export type ProjectLoopResult =
  | { claimed: false }
  | { claimed: true; issue: Issue; run: ProviderRunResult };

export type ProjectLoopDecision = {
  allowed: boolean;
  authority: string;
  issue: Issue | null;
  provider: string;
  reason: "dependency_blocker" | "no_work" | "project_hold" | "provider_runtime" | "ready" | "user_pause";
  scope: string;
};

export function selectedProvider(
  project: Project,
  selection: AgentRecommendation,
  providers: ProjectLoopInput["providers"]
): ExecutorProvider {
  if (isExecutorProviderId(selection.provider)) {
    const preferred = providers[selection.provider];
    if (preferred) {
      assertProviderReady(preferred, project.id);
      return preferred;
    }
    throw new Error(`project ${project.id} provider "${selection.provider}" is not registered`);
  }
  return projectProvider(project, providers);
}

export function issueProviderAvailable(
  db: RunnerDatabase,
  project: Project,
  issue: Issue,
  providers: ProjectLoopInput["providers"],
  now: Date | string | undefined
): boolean {
  const providerID = issueProviderID(db, project, issue);
  const provider = isExecutorProviderId(providerID) ? providers[providerID] : undefined;
  void now;
  return evaluateQueueCandidate({ provider: providerAvailability(providerID, provider) }).length === 0;
}

export function assertProviderReady(provider: ExecutorProvider, projectID: string): void {
  const status = provider.runtimeStatus?.();
  if (status?.ready !== false) return;
  throw new Error(`project ${projectID} provider "${provider.id}" is not ready: ${status.reason || "configuration required"}`);
}

export function issueProviderID(db: RunnerDatabase, project: Project, issue: Issue): string {
  const selection = resolveExecutorSelection(db, project, issue);
  return isExecutorProviderId(selection.provider) ? selection.provider : project.provider.trim();
}

export function decision(
  allowed: boolean,
  authority: string,
  issue: Issue | null,
  provider: string,
  reason: ProjectLoopDecision["reason"],
  scope: string
): ProjectLoopDecision {
  return { allowed, authority, issue, provider, reason, scope };
}

export function recordProjectLoopDecision(db: RunnerDatabase, input: ProjectLoopDecision): void {
  if (!input.issue) return;
  const payload = JSON.stringify({
    authority: input.authority,
    decision: input.allowed ? "continue" : "stop",
    provider: input.provider,
    reason: input.reason,
    scope: input.scope
  });
  const previous = db.sqlite.query<{ payload: string }, [number]>(`
    select payload from issue_events where issue_id=? and type='issue.runner_scope_decision'
    order by id desc limit 1
  `).get(input.issue.id)?.payload;
  if (!input.allowed && previous === payload) return;
  db.sqlite.run(
    `insert into issue_events (issue_id, type, payload, created_at) values (?, 'issue.runner_scope_decision', ?, ?)`,
    [input.issue.id, payload, issueTimestamp()]
  );
}

export function issueExecutionNoLongerCurrent(db: RunnerDatabase, issueID: number, runID: string): boolean {
  const issue = getIssue(db, issueID);
  if (!issue || CLOSED_ISSUE_STATUSES.has(issue.status)) return true;
  const run = listIssueRuns(db, issueID).find((item) => item.id === runID);
  return !run || run.ended_at !== "";
}

export const CLOSED_ISSUE_STATUSES = new Set(["done", "failed", "cancelled", "needs_user"]);

export function mustGetProject(db: RunnerDatabase, projectId: string): Project {
  const project = getProject(db, projectId);
  if (!project) throw new Error(`project ${projectId} not found`);
  return project;
}

export function projectProvider(project: Project, providers: ProjectLoopInput["providers"]): ExecutorProvider {
  const providerID = project.provider.trim();
  if (!isExecutorProviderId(providerID)) throw new Error(`project ${project.id} provider "${providerID}" is not supported`);
  const provider = providers[providerID];
  if (!provider) throw new Error(`project ${project.id} provider "${providerID}" is not registered`);
  assertProviderReady(provider, project.id);
  return provider;
}

export function buildIssuePromptForTest(project: Project, issue: Issue, database?: RunnerDatabase): string {
  return buildIssuePrompt(project, issue, database);
}

const ISSUE_SOURCE_SECTION = new RegExp(`^## ${ISSUE_SOURCE_HEADING_PATTERN}[ \\t]*\\r?\\n[\\s\\S]*?(?=^## |(?![\\s\\S]))`, "gm");

export function buildIssuePrompt(project: Project, issue: Issue, database?: RunnerDatabase): string {
  const title = issue.title.trim();
  // 原文保持存储格式；仅在进入模型提示词时消除分拣控制标记。
  const description = issue.description.trim().replace(ISSUE_SOURCE_SECTION, neutralize);
  const original = description === "" || description === title
    ? title
    : [`# ${title}`, "", description].join("\n");
  const base = database ? withAwaitedIssueContext(database, issue.id, issue.attempt_count, original) : original;
  const humanDecisions = database && issue.source_session_id.startsWith("github:") ? githubWorkExecutionContext(database, issue.id) : "";
  const dispatchReview = database ? dispatchReviewPromptSection(database, issue) : "";
  const fromExternalChat = issue.source_turn_id.startsWith("inbox_chat:");
  return withRunnerContext(project, issue, [base, humanDecisions, dispatchReview, "", issueExecutionContext(issue.id, { fromExternalChat })].filter(Boolean).join("\n"), database);
}

export function withRunnerContext(project: Project, issue: Issue, prompt: string, database?: RunnerDatabase): string {
  return withMcpRequirementContext(
    project,
    issue,
    withSkillIntentContext(project, issue, withThreadFollowupContext(database, issue.id, withGovernedRetryContext(database, issue, prompt)), database)
  );
}

export const SUPERVISOR_RETRY_EVENT = "issue.supervisor_retry";

export const MAX_RETRY_CONTEXT_CHARS = 4_000;

export function withGovernedRetryContext(database: RunnerDatabase | undefined, issue: Issue, prompt: string): string {
  const context = governedRetryContext(database, issue);
  if (!context) return prompt.trim();
  return [
    prompt.trim(),
    "",
    "## Governed retry context",
    "The Runner authorized this new attempt after Supervisor revalidation. The resolution below addresses the previous attempt's blocker. Apply it only within the original Issue goal and non-goals; it does not authorize unrelated expansion.",
    context.decisionID ? `Decision: ${context.decisionID}` : "",
    `Resolution: ${context.reason}`
  ].filter(Boolean).join("\n").trim();
}

export function governedRetryContext(
  database: RunnerDatabase | undefined,
  issue: Issue
): { decisionID: string; reason: string } | null {
  if (!database) return null;
  const event = listIssueEvents(database, issue.id, { limit: 1, types: [SUPERVISOR_RETRY_EVENT, "github.review_followup.v1"] })[0];
  if (!event) return null;
  try {
    const payload = JSON.parse(event.payload) as Record<string, unknown>;
    const reason = boundedPromptText(payload.reason, MAX_RETRY_CONTEXT_CHARS);
    if (reason === "") return null;
    return {
      decisionID: boundedPromptText(payload.decision_id, 512),
      reason
    };
  } catch {
    return null;
  }
}

export function boundedPromptText(value: unknown, limit: number): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, limit);
}

export function withSkillIntentContext(project: Project, issue: Issue, prompt: string, database?: RunnerDatabase): string {
  if (!hasSkillIntentContext(project, issue)) return prompt.trim();
  const policy = parseSkillPolicy(project.default_skill_policy);
  const metadata = matchedSkillMetadata(issue, policy, database, project);
  const skillContext = [
    "",
    "## Skill Intent Context",
    `Required skill intents: ${issue.required_skill_intents}`,
    `Recommended skill intents: ${issue.recommended_skill_intents}`,
    `Project default skill policy: ${JSON.stringify(policy)}`,
    metadata.length > 0 ? `Matched skills metadata: ${JSON.stringify(metadata)}` : ""
  ].filter((line) => line !== "").join("\n");
  return `${prompt.trim()}${skillContext}`.trim();
}

/** 远程项目引用的托管 Skill 版本：随运行下发到节点，节点按版本缓存。 */
export function remoteSkillPackages(project: Project, issue: Issue, database: RunnerDatabase): Array<{ directory: string; path: string }> {
  if (!hasSkillIntentContext(project, issue)) return [];
  return matchedManagedSkills(issue, parseSkillPolicy(project.default_skill_policy), database, project)
    .flatMap(({ installed }) => installed ? [{
      directory: currentSkillRevision(installed).directory,
      path: revisionPath(dirname(database.path), currentSkillRevision(installed))
    }] : []);
}

export function matchedSkillMetadata(issue: Issue, policy: ReturnType<typeof parseSkillPolicy>, database?: RunnerDatabase, project?: Project) {
  // 远程项目的 Skill 目录在节点上，以占位符引用，节点下发后替换成本机缓存路径。
  const remote = project ? isRemoteProjectCwd(project.cwd) : false;
  return matchedManagedSkills(issue, policy, database, project).map(({ installed, skill }) => ({
    ...skillSummary(skill),
    ...(installed && database ? {
      revision: installed.revision,
      base_directory: remote
        ? `${NODE_SKILL_ROOT_TOKEN}/${currentSkillRevision(installed).directory}`
        : revisionPath(dirname(database.path), currentSkillRevision(installed)),
      usage: "Read SKILL.md and its referenced resources. Keep this version immutable; write outputs and install dependencies in the task workspace."
    } : {})
  }));
}

export function matchedManagedSkills(issue: Issue, policy: ReturnType<typeof parseSkillPolicy>, database?: RunnerDatabase, project?: Project) {
  const requested = new Set(mergeSkillIntents(
    issue.required_skill_intents,
    issue.recommended_skill_intents,
    policy.required,
    policy.recommended
  ));
  if (requested.size === 0) return [];
  const managed = database ? visibleManagedSkills(dirname(database.path), project?.id) : [];
  const disabled = database ? managedSkillPolicy(database, project?.id).disabled : [];
  return listSkillRegistry(database ? libraryRegistryOptions(database, project) : {})
    .filter((skill) => requested.has(skill.id) || requested.has(skill.name))
    .filter(skill => !disabled.includes(skill.id))
    .map(skill => ({ installed: managed.find(item => item.id === skill.id), skill }));
}

export function hasSkillIntentContext(project: Project, issue: Issue): boolean {
  return issue.required_skill_intents !== "[]" || issue.recommended_skill_intents !== "[]" || project.default_skill_policy !== "{}";
}

export function withMcpRequirementContext(project: Project, issue: Issue, prompt: string): string {
  if (!hasMcpRequirementContext(project, issue)) return prompt.trim();
  const mcpContext = [
    "",
    "## MCP Requirement Context",
    `Required MCP capabilities: ${issue.required_mcp_capabilities}`,
    `Recommended MCP capabilities: ${issue.recommended_mcp_capabilities}`,
    `Project default MCP policy: ${JSON.stringify(parseMcpPolicy(project.default_mcp_policy))}`,
    `Available MCP registry: ${JSON.stringify(publicMcpRegistry().slice(0, 24))}`
  ].join("\n");
  return `${prompt.trim()}${mcpContext}`.trim();
}

export function hasMcpRequirementContext(project: Project, issue: Issue): boolean {
  return issue.required_mcp_capabilities !== "[]" || issue.recommended_mcp_capabilities !== "[]" || project.default_mcp_policy !== "{}";
}

export function skillSummary(skill: ReturnType<typeof listSkillRegistry>[number]) {
  return { id: skill.id, name: skill.name, description: skill.description, risk_level: skill.risk_level, allowed_roles: skill.allowed_roles };
}

export async function runProjectLoopOnce(loopInput: ProjectLoopInput): Promise<ProjectLoopResult> {
  const project = mustGetProject(loopInput.database, loopInput.projectId);
  const input = withProjectProviders(loopInput, project);
  const decision = projectLoopDecision(input, true);
  if (!decision.allowed) {
    recordProjectLoopDecision(input.database, decision);
    return { claimed: false };
  }
  await refreshSafeWorkspaceWaits(input.database, project.id);
  const claim = reserveNextIssue(input.database, project.id, (candidate) => (
    issueProviderAvailable(input.database, project, candidate, input.providers, input.now)
  ), input.now);
  if (!claim) return { claimed: false };
  return runReservedIssue(input, project, claim, decision);
}

export function projectLoopDecision(loopInput: ProjectLoopInput, forceOnce: boolean): ProjectLoopDecision {
  const project = mustGetProject(loopInput.database, loopInput.projectId);
  const input = withProjectProviders(loopInput, project);
  const firstQueued = peekNextTodoIssue(input.database, project.id);
  const firstReady = peekNextReadyIssue(input.database, project.id);
  const projectReasons = evaluateQueueCandidate({ project, forceOnce });
  if (projectReasons[0]?.code === "project_hold") {
    return decision(false, "project_holds", firstQueued, project.provider, "project_hold", `project:${project.id}`);
  }
  if (projectReasons.some((reason) => reason.code === "auto_run_off")) {
    return decision(false, "projects.auto_run", firstQueued, project.provider, "user_pause", `project:${project.id}`);
  }
  if (!firstReady) {
    // PI 派发前审查尚未完成：沿用依赖等待语义（看门狗不告警），authority/scope 标明真实原因。
    if (firstQueued && dispatchReviewPending(input.database, firstQueued)) {
      return decision(false, "issue.pi_dispatch_review.v1", firstQueued, "", "dependency_blocker", "pi_dispatch_review");
    }
    return firstQueued
      ? decision(false, "work_relations(kind=depends_on)+issues.status+readiness-evidence-projection", firstQueued, "", "dependency_blocker", "dependency_subgraph")
      : decision(false, "issues.status", null, "", "no_work", `project:${project.id}`);
  }
  const runnable = peekNextReadyIssue(input.database, project.id, (issue) => (
    issueProviderAvailable(input.database, project, issue, input.providers, input.now)
  ));
  if (!runnable) {
    const provider = issueProviderID(input.database, project, firstReady);
    const authority = isExecutorProviderId(provider) && input.providers[provider] !== undefined
      ? "issue.provider_deferred"
      : "runner.providers";
    return decision(false, authority, firstReady, provider, "provider_runtime", `provider:${provider || "unknown"}`);
  }
  const provider = issueProviderID(input.database, project, runnable);
  return decision(true, "work_relations(kind=depends_on)+issues.status+readiness-evidence-projection", runnable, provider, "ready", `issue:${runnable.id}`);
}

async function runReservedIssue(
  input: ProjectLoopInput,
  project: Project,
  { issue, reservation }: NonNullable<ReturnType<typeof reserveNextIssue>>,
  decision: ProjectLoopDecision
): Promise<ProjectLoopResult> {
  const claimedRunID = reservation.run_id;
  let stage = "prepare_reserved_run";
  let providerID: ExecutorProviderId = asProviderId(decision.provider);
  try {
    const prepared = await prepareReservedIssueRun(input.database, reservation);
    if (prepared.status !== "ready") return { claimed: false };
    stage = "record_dispatch_decision";
    recordProjectLoopDecision(input.database, { ...decision, issue });
    publishIssueStatus(input, issue);
    stage = "prepare_provider_input";
    const selection = resolveExecutorSelection(input.database, project, issue);
    const provider = selectedProvider(project, selection, input.providers);
    providerID = provider.id;
    // 开工前将中心已缓存的勾选附件直接落盘到工作区 .xuanwu/attachments/，避免 agent 因 CLI 鉴权或版本问题拿不到图。
    if (input.database.stateDir) {
      try { stageCachedIssueAttachmentsToWorkspace(input.database, input.database.stateDir, issue.description, project.cwd); } catch { /* 不挡开工 */ }
    }
    const prompt = buildIssuePrompt(project, issue, input.database);
    const serviceTier = resolveServiceTier(issue, selection, project);
    const providerInput = {
      agentProfileId: selection.profile_id,
      agentRole: selection.agent_role,
      bus: input.bus,
      capabilitySummary: provider.capabilities.join(","),
      database: input.database,
      issueId: issue.id,
      issueRunId: claimedRunID,
      projectId: project.id,
      cwd: project.cwd,
      images: issuePromptImages(input.database, prompt),
      ...(isRemoteProjectCwd(project.cwd) ? { skillPackages: remoteSkillPackages(project, issue, input.database) } : {}),
      prompt,
      model: selection.model,
      onProjectSlotReleased: input.onProjectSlotReleased,
      reasoningEffort: selection.reasoning_effort,
      approvalPolicy: selection.approval_policy || project.approval_policy,
      executionPolicyRequest: selection.execution_policy,
      executionPolicyResolutionSource: selection.execution_policy_source,
      sandbox: selection.sandbox || project.sandbox,
      serviceTier: serviceTier.value,
      serviceTierSource: serviceTier.source,
      selectionReason: selection.selection_reason
    };
    stage = "dispatch_provider";
    const result = await runIssueWithProvider(provider, providerInput);
    await reconcileProviderOutcome({
      bus: input.bus,
      database: input.database,
      issueID: issue.id,
      issueRunID: claimedRunID,
      now: optionalDate(input.now),
      providerID: provider.id,
      providerRunID: result.runId
    });
    return { claimed: true, issue, run: result };
  } catch (error) {
    const unstartedOnly = stage !== "dispatch_provider";
    if (unstartedOnly) logIssueRunError(issue.id, claimedRunID, stage, error);
    if (!isProviderInterruptedError(error) && !issueExecutionNoLongerCurrent(input.database, issue.id, claimedRunID)) {
      await reconcileProviderOutcome({
        bus: input.bus,
        database: input.database,
        issueID: issue.id,
        issueRunID: claimedRunID,
        now: optionalDate(input.now),
        providerID,
        unstartedOnly,
        reportedOutcome: {
          outcome: "failed",
          reason: error instanceof Error ? error.message : String(error)
        }
      });
    }
    return { claimed: true, issue, run: { runId: "provider_terminal" } };
  }
}

/** 远程项目改用其节点上的 provider；节点离线时这些 provider 报告未就绪，任务排队等待。 */
export function withProjectProviders(input: ProjectLoopInput, project: Project): ProjectLoopInput {
  const providers = providersForProjectCwd(input.providers, project.cwd);
  return providers === input.providers ? input : { ...input, providers };
}

export function publishIssueStatus(input: ProjectLoopInput, issue: Issue): void {
  input.bus?.publish({
    issueId: issue.id,
    payload: JSON.stringify({ status: issue.status }),
    projectId: issue.project_id,
    type: "issue.status_changed"
  });
}

export type ResolvedServiceTier = { source: string; value: string };

export function resolveServiceTier(issue: Issue, selection: AgentRecommendation, project: Project): ResolvedServiceTier {
  const issueTier = cleanString(issue.service_tier);
  if (issueTier !== "") return { value: issueTier, source: "issue" };
  const profileTier = cleanString(selection.service_tier);
  if (selection.profile_id !== "" && profileTier !== "") return { value: profileTier, source: "agent_profile" };
  const projectTier = cleanString(project.default_service_tier);
  if (projectTier !== "") return { value: projectTier, source: "project" };
  return { value: "", source: "standard" };
}
