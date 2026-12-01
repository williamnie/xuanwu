import { recoverIssueWithProvider } from "../../runner/providerRuntime.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { upsertAgentSession } from "../../db/repositories/agentSessions.ts";
import { recordIssueEvent } from "../../db/repositories/issueEvents.ts";
import {
  insertIssueRunRecord,
  mustGetCurrentOpenIssueRun,
  updateIssueRuntime
} from "../../db/repositories/issueRuns.ts";
import { prepareReservedIssueRun } from "../run/runPreparation.ts";
import { listIssueRuns, type Issue, type IssueRun } from "../../db/repositories/issues.ts";
import { getProject, ProjectNotFoundError, type Project } from "../../db/repositories/projects.ts";
import { updateIssue } from "../../db/repositories/issueUpdate.ts";
import { forceRetryIssue } from "../../db/repositories/issueActions.ts";
import { isExecutorProviderId, isProviderInterruptedError, type ExecutorProvider, type ExecutorProviderId } from "../../providers/types.ts";
import { reconcileProviderOutcome } from "../../runner/providerOutcome.ts";
import { resolveExecutorSelection } from "../../pi/runtime/agentOrchestration.ts";
import { requestIssuePiAcceptance } from "../../runner/piAcceptanceRequest.ts";
import {
  assertWorkspaceReacquisition,
  commitWorkspaceReacquisition,
  type WorkspaceReacquisition
} from "./workspaceWait.ts";
import { cleanString, errorMessage } from "../../util/values.ts";
import { providersForProjectID } from "../../nodes/remoteExecution.ts";
import {
  type HumanReviewRequest,
  type HumanReviewRuntime,
  HUMAN_REVIEW_EVENT_TYPES,
  revisionPrompt,
  requiredText,
  mustGetIssue,
  HumanReviewConflictError,
  positiveInteger
} from "./humanReviewModel.ts";
import { readIssueDecisionProjection } from "./humanReviewProjection.ts";
import { bt } from "../../i18n/text.ts";

export async function resumeRevisionInSameSession(
  db: RunnerDatabase,
  issue: Issue,
  request: HumanReviewRequest,
  feedback: string,
  runtime: HumanReviewRuntime,
  workspace: WorkspaceReacquisition | null
): Promise<Issue> {
  const previousRun = listIssueRuns(db, issue.id)
    .filter((run) => cleanString(run.provider_session_id) !== "")
    .at(-1);
  if (!previousRun) throw new Error(bt("b.domain.review.humanReviewResume.1"));
  const providerID = cleanString(previousRun.provider);
  const currentProject = getProject(db, issue.project_id);
  // 只认 Issue 上显式指定的执行者（如用户让改成 Claude）；项目默认值与历史 Run 不同不算换人。
  const selection = currentProject && cleanString(issue.agent_profile_id) ? resolveExecutorSelection(db, currentProject, issue) : null;
  const selectedProvider = selection && selection.profile_id === cleanString(issue.agent_profile_id) ? cleanString(selection.provider) : "";
  if (selectedProvider && selectedProvider !== providerID && isExecutorProviderId(selectedProvider)) {
    // 执行者已改（如 codex → claude）：旧 Session 属于另一个 provider，续不了；按新配置开新一轮。
    return startRevisionWithNewExecutor(db, issue, request, feedback, workspace, providerID, selectedProvider);
  }
  if (!isExecutorProviderId(providerID)) throw new Error(bt("b.domain.review.humanReviewResume.2", { providerID }));
  const provider = providersForProjectID(db, runtime.providers, issue.project_id)?.[providerID];
  if (!provider || (!provider.recover && !provider.sendSessionMessage) || !provider.capabilities.includes("resume_session")) {
    throw new Error(bt("b.domain.review.humanReviewResume.3", { providerID }));
  }
  // 远程节点离线时不创建注定失败的 Run；请求保持 open，节点恢复后可直接再提交。
  const status = provider.runtimeStatus?.();
  if (status?.mode === "remote" && !status.ready) {
    throw new Error(bt("b.domain.review.humanReviewResume.5", { value: status.reason || bt("b.domain.review.humanReviewResume.4") }));
  }
  const project = getProject(db, issue.project_id);
  if (!project) throw new ProjectNotFoundError();

  const prepare = db.transaction(() => {
    requireCurrentReviewRequest(db, issue.id, { review_request_id: request.id, review_revision: request.revision });
    assertWorkspaceReacquisition(db, issue.id, request, workspace);
    recordIssueEvent(db, issue.id, "issue.comment", {
      author: "user",
      body: feedback,
      source: "human_review_request_changes"
    });
    updateIssue(db, issue.id, { error: "", status: "in_progress" });
    commitWorkspaceReacquisition(db, issue.id, workspace);
    const run = insertIssueRunRecord(db, issue.id, { provider: providerID });
    recordIssueEvent(db, issue.id, HUMAN_REVIEW_EVENT_TYPES.revisionRequested, {
      feedback,
      new_run_id: run.run_id,
      provider: providerID,
      provider_session_id: previousRun.provider_session_id,
      request_id: request.id,
      revision: request.revision,
      resumed_from_run_id: previousRun.id,
      status: "executing"
    });
    return run;
  });
  const reservation = prepare.immediate();
  const preparation = await prepareReservedIssueRun(db, reservation);
  if (preparation.status !== "ready") throw new Error("Run preparation claim was invalidated before Session resume");
  const run = preparation.run;
  const context: RevisionContext = { db, feedback, issue, previousRun, providerID, request, run, runtime };
  try {
    mustGetCurrentOpenIssueRun(db, issue.id, run.id);
    if (provider.recover) {
      // 与 PI 续跑同一条 Run 事件链路：终态、命令观测与验收请求都由 Run 收口，不依赖会话轮询。
      // 一轮可能远超 HTTP 超时，提交后立即返回，执行在后台完成。
      recordRevisionResumed(context, previousRun.provider_session_id, "");
      void finishRecoveredRevision(context, provider, project);
      return mustGetIssue(db, issue.id);
    }
    const result = await provider.sendSessionMessage!({
      cwd: project.cwd,
      prompt: revisionPrompt(issue, request, feedback),
      projectId: project.id,
      sessionId: previousRun.provider_session_id
    });
    const sessionID = cleanString(result.provider_session_id)
      || cleanString(result.sessionId)
      || previousRun.provider_session_id;
    const turnID = requiredText(result.turn_id, "provider turn id");
    updateIssueRuntime(db, issue.id, {
      issue_run_id: run.id,
      provider: providerID,
      provider_session_id: sessionID,
      provider_turn_id: turnID,
      metadata: revisionMetadata(context)
    });
    recordRevisionResumed(context, sessionID, turnID);
    return mustGetIssue(db, issue.id);
  } catch (error) {
    recordRevisionFailure(context, error);
    throw error;
  }
}

function startRevisionWithNewExecutor(
  db: RunnerDatabase,
  issue: Issue,
  request: HumanReviewRequest,
  feedback: string,
  workspace: WorkspaceReacquisition | null,
  previousProvider: string,
  selectedProvider: string
): Issue {
  db.transaction(() => {
    requireCurrentReviewRequest(db, issue.id, { review_request_id: request.id, review_revision: request.revision });
    assertWorkspaceReacquisition(db, issue.id, request, workspace);
    recordIssueEvent(db, issue.id, "issue.comment", { author: "user", body: feedback, source: "human_review_request_changes" });
    recordIssueEvent(db, issue.id, HUMAN_REVIEW_EVENT_TYPES.superseded, {
      action: "request_changes", comment: feedback, request_id: request.id, revision: request.revision,
      reason: `executor_changed:${previousProvider}->${selectedProvider}`
    });
    recordIssueEvent(db, issue.id, "issue.human_review_response_applied.v1", {
      action: "request_changes", comment: feedback, request_id: request.id, revision: request.revision, status: "in_progress"
    });
    commitWorkspaceReacquisition(db, issue.id, workspace);
  }).immediate();
  return forceRetryIssue(db, issue.id);
}

type RevisionContext = {
  db: RunnerDatabase;
  feedback: string;
  issue: Issue;
  previousRun: IssueRun;
  providerID: ExecutorProviderId;
  request: HumanReviewRequest;
  run: { id: string };
  runtime: HumanReviewRuntime;
};

function revisionMetadata(context: RevisionContext): Record<string, unknown> {
  return {
    human_review_request_id: context.request.id,
    human_review_revision: context.request.revision,
    resumed_from_run_id: context.previousRun.id,
    revision_source: "human_review"
  };
}

async function finishRecoveredRevision(context: RevisionContext, provider: ExecutorProvider, project: Project): Promise<void> {
  const { db, issue, request, run, runtime, providerID } = context;
  const selection = resolveExecutorSelection(db, project, issue);
  const serviceTier = issue.service_tier.trim() || project.default_service_tier.trim();
  try {
    const result = await recoverIssueWithProvider(provider, {
      agentProfileId: selection.profile_id,
      agentRole: selection.agent_role,
      approvalPolicy: selection.approval_policy || project.approval_policy,
      executionPolicyRequest: selection.execution_policy,
      executionPolicyResolutionSource: selection.execution_policy_source,
      bus: runtime.bus,
      capabilitySummary: provider.capabilities.join(","),
      cwd: project.cwd,
      database: db,
      issueId: issue.id,
      issueRunId: run.id,
      model: selection.model,
      projectId: project.id,
      prompt: revisionPrompt(issue, request, context.feedback),
      reasoningEffort: selection.reasoning_effort,
      sandbox: selection.sandbox || project.sandbox,
      selectionReason: selection.selection_reason,
      serviceTier,
      serviceTierSource: issue.service_tier.trim() ? "issue" : serviceTier ? "project" : "standard",
      session: { provider: providerID, sessionId: context.previousRun.provider_session_id }
    });
    await reconcileProviderOutcome({
      bus: runtime.bus, database: db, issueID: issue.id, issueRunID: run.id, providerID, providerRunID: result.runId
    });
  } catch (error) {
    if (isProviderInterruptedError(error)) return;
    try {
      recordRevisionFailure(context, error);
    } catch (recordError) {
      console.error(JSON.stringify({ event: "human_revision.failure_record_failed", error: errorMessage(recordError), issue_id: issue.id }));
    }
  }
}

function recordRevisionResumed(context: RevisionContext, sessionID: string, turnID: string): void {
  const { db, feedback, issue, previousRun, providerID, request, run, runtime } = context;
  upsertAgentSession(db, {
    issue_id: issue.id,
    project_id: issue.project_id,
    provider: providerID,
    provider_session_id: sessionID,
    raw_ref: { provider_turn_id: turnID },
    status: "running",
    title: issue.title
  });
  recordIssueEvent(db, issue.id, HUMAN_REVIEW_EVENT_TYPES.revisionResumed, {
    feedback,
    new_run_id: run.id,
    provider: providerID,
    provider_session_id: sessionID,
    provider_turn_id: turnID,
    request_id: request.id,
    revision: request.revision,
    resumed_from_run_id: previousRun.id
  });
  recordIssueEvent(db, issue.id, "issue.human_review_response_applied.v1", {
    action: "request_changes",
    comment: feedback,
    request_id: request.id,
    revision: request.revision,
    status: "in_progress"
  });
  recordIssueEvent(db, issue.id, "issue.status_changed", {
    reason: "human_requested_changes",
    status: "in_progress"
  });
  runtime.bus?.publish({
    issueId: issue.id,
    projectId: issue.project_id,
    status: "in_progress",
    type: "issue.status_changed"
  });
}

function recordRevisionFailure(context: RevisionContext, error: unknown): void {
  const { db, issue, request, run } = context;
  const now = new Date().toISOString();
  const closed = db.sqlite.run(
    "update issue_runs set status='failed', ended_at=?, exit_reason='human_revision_resume_failed', error=? where id=? and ended_at=''",
    [now, errorMessage(error), run.id]
  );
  recordIssueEvent(db, issue.id, HUMAN_REVIEW_EVENT_TYPES.revisionResumeFailed, {
    error: errorMessage(error),
    request_id: request.id,
    revision: request.revision,
    run_id: run.id
  });
  // Run 已由 provider 错误事件收口时，验收请求已随终态发出，不再重复。
  if (closed.changes === 0) return;
  requestIssuePiAcceptance(db, issue.id, {
    reason: `human revision resume failed: ${errorMessage(error)}`,
    source: "human_review_resume"
  });
}

export function requireCurrentReviewRequest(
  db: RunnerDatabase,
  issueID: number,
  input: Record<string, unknown>
): HumanReviewRequest {
  const projection = readIssueDecisionProjection(db, issueID);
  const request = projection.request;
  if (projection.owner !== "human" || !request || request.status !== "open") {
    throw new HumanReviewConflictError(bt("b.domain.review.humanReviewResume.6"));
  }
  const requestID = requiredText(input.review_request_id, "review_request_id");
  const revision = positiveInteger(input.review_revision, "review_revision");
  if (requestID !== request.id || revision !== request.revision) {
    throw new HumanReviewConflictError(bt("b.domain.review.humanReviewResume.7"));
  }
  return request;
}
