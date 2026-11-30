import { evaluateQueueCandidate } from "./queueEligibility.ts";
import { reserveNextIssue, peekNextReadyIssue, peekNextTodoIssue } from "../db/repositories/issueQueue.ts";
import { type Issue } from "../db/repositories/issues.ts";
import { dispatchReviewPending } from "../domain/work/dispatchReview.ts";
import type { Project } from "../db/repositories/projects.ts";
import { runIssueWithProvider } from "./providerRuntime.ts";
import { issuePromptImages } from "./issuePromptImages.ts";
import { resolveExecutorSelection, type AgentRecommendation } from "../pi/runtime/agentOrchestration.ts";
import { asProviderId, isExecutorProviderId, isProviderInterruptedError, type ExecutorProviderId } from "../providers/types.ts";
import { logIssueRunError } from "../observability/issueRunDiagnostics.ts";
import { reconcileProviderOutcome } from "./providerOutcome.ts";
import { prepareReservedIssueRun } from "../domain/run/runPreparation.ts";
import { refreshSafeWorkspaceWaits } from "../domain/review/workspaceWait.ts";
import { cleanString } from "../util/values.ts";
import { providersForProjectCwd } from "../nodes/remoteExecution.ts";
import { isRemoteProjectCwd } from "../nodes/projectLocation.ts";
import type { ProjectLoopInput, ProjectLoopResult, ProjectLoopDecision } from "./projectLoop.model.ts";
import { mustGetProject, recordProjectLoopDecision, issueProviderAvailable, decision, issueProviderID, selectedProvider, issueExecutionNoLongerCurrent } from "./projectLoop.readiness.ts";
import { buildIssuePrompt, remoteSkillPackages } from "./projectLoop.prompt.ts";
import { optionalDate } from "./issueWatchdog.values.ts";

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
