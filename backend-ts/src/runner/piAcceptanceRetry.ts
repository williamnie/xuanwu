import { mustGetIssue } from "./piAcceptanceRequest.ts";
import { PI_ACCEPTANCE_APPLIED_EVENT, type PiAcceptanceApplicationRuntime, assertCurrentCard, requestUser, continuationPrompt, PI_CONTINUATION_PROGRESS_EVENT, PI_HUMAN_ACCEPTANCE_HONORED_EVENT, parseJson, MAX_AUTOMATIC_FRESH_SESSION_RETRIES, retryPrompt } from "./piAcceptanceApplication.ts";
import { providersForProjectID } from "../nodes/remoteExecution.ts";
import { errorMessage, cleanString, nonNegativeInteger, objectValue } from "../util/values.ts";
import { githubWorkExecutionContext } from "../integrations/github/issueWorkflow.ts";
import { reconcileProviderOutcome } from "./providerOutcome.ts";
import { recoverIssueWithProvider, runIssueWithProvider } from "./providerRuntime.ts";
import { isExecutorProviderId, isProviderInterruptedError } from "../providers/types.ts";
import type { PiAcceptanceDecision } from "../pi/issues/issueAcceptance.ts";
import { resolveExecutorSelection } from "../pi/runtime/agentOrchestration.ts";
import type { CompletionCard } from "../domain/acceptance/completionCard.ts";
import { getProject } from "../db/repositories/projects.ts";
import { listIssueRuns, type Issue } from "../db/repositories/issues.ts";
import { prepareReservedIssueRun } from "../domain/run/runPreparation.ts";
import { insertIssueRunRecord } from "../db/repositories/issueRuns.ts";
import { recordIssueEvent, listIssueEvents } from "../db/repositories/issueEvents.ts";
import type { RunnerDatabase } from "../db/database.ts";
import { codexHeldReason, codexWriterHolder } from "../providers/codex/writerLockHolder.ts";
import { bt } from "../i18n/text.ts";

export const PI_ACCEPTANCE_DESKTOP_TAKEOVER_EVENT = "issue.pi_acceptance_desktop_takeover.v1";
const ACTIVE_WRITER_ERROR = /already has an active writer/i;

/** 检测该 Provider 会话是否已被用户在桌面端/终端接管（已有更新的 desktop_hook 对话，或 Codex 写锁正被外部进程持有）。 */
export async function desktopTakeoverReason(
  db: RunnerDatabase,
  providerID: string,
  sessionId: string,
  sinceIso?: string
): Promise<string | null> {
  const trimmedSession = sessionId.trim();
  if (!trimmedSession) return null;
  const newerDesktopTurn = sinceIso?.trim()
    ? db.sqlite.query<{ started_at: string }, [string, string]>(
      `select started_at from agent_turns
       where origin='desktop_hook' and session_id=? and started_at<>'' and julianday(started_at)>julianday(?)
       order by started_at desc limit 1`
    ).get(trimmedSession, sinceIso)
    : db.sqlite.query<{ started_at: string }, [string]>(
      `select started_at from agent_turns
       where origin='desktop_hook' and session_id=? and started_at<>''
       order by started_at desc limit 1`
    ).get(trimmedSession);
  if (newerDesktopTurn) {
    return `原会话（${trimmedSession.slice(-12)}）已在桌面端由你接管继续对话，暂停自动续跑或重试，避免冲突或重复开启新会话。`;
  }
  if (providerID === "codex") {
    const holder = await codexWriterHolder(trimmedSession);
    if (holder) {
      return `${codexHeldReason(holder)} 已暂停自动续跑，避免撞锁或另开新会话。`;
    }
  }
  return null;
}

export async function continueSameSession(
  runtime: PiAcceptanceApplicationRuntime,
  card: CompletionCard,
  decision: PiAcceptanceDecision
): Promise<Issue> {
  const db = runtime.database;
  const issue = mustGetIssue(db, card.issue.id);
  const previousRun = listIssueRuns(db, issue.id).find((run) => run.id === card.run.id);
  if (!previousRun || previousRun.provider_session_id === "") {
    return requestUser(runtime, card, {
      ...decision,
      decision: "needs_user",
      rationale: bt("b.runner.piAcceptanceRetry.1", { rationale: decision.rationale })
    });
  }
  const providerID = previousRun.provider;
  if (!isExecutorProviderId(providerID)) throw new Error(`unsupported provider for same-session continuation: ${providerID}`);
  // 远程项目在其节点上续跑。
  const provider = providersForProjectID(db, runtime.providers, issue.project_id)?.[providerID];
  if (!provider?.recover || !provider.capabilities.includes("resume_session")) {
    return requestUser(runtime, card, {
      ...decision,
      decision: "needs_user",
      rationale: bt("b.runner.piAcceptanceRetry.2", { providerID, rationale: decision.rationale })
    });
  }
  const project = getProject(db, issue.project_id);
  if (!project) throw new Error(`Project ${issue.project_id} not found`);
  const takeover = await desktopTakeoverReason(db, providerID, previousRun.provider_session_id, previousRun.finished_at || previousRun.started_at);
  if (takeover) {
    recordIssueEvent(db, issue.id, PI_ACCEPTANCE_DESKTOP_TAKEOVER_EVENT, {
      action: "continue_same_session",
      card_fingerprint: card.fingerprint,
      provider_session_id: previousRun.provider_session_id,
      reason: takeover
    });
    return requestUser(runtime, card, {
      ...decision,
      decision: "needs_user",
      rationale: `${takeover}（原续跑原因：${decision.rationale}）`
    });
  }
  const reservation = db.transaction(() => {
    assertCurrentCard(db, card);
    const created = insertIssueRunRecord(db, issue.id);
    recordIssueEvent(db, issue.id, PI_ACCEPTANCE_APPLIED_EVENT, {
      action: decision.decision,
      card_fingerprint: card.fingerprint,
      decision,
      new_run_id: created.run_id,
      resumed_from_run_id: previousRun.id,
      status: "in_progress"
    });
    return created;
  }).immediate();
  const preparation = await prepareReservedIssueRun(db, reservation);
  if (preparation.status !== "ready") throw new Error("Run preparation claim was invalidated before provider recovery");
  const newRun = preparation.run;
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
      issueRunId: newRun.id,
      model: selection.model,
      projectId: project.id,
      prompt: [continuationPrompt({ ...issue, description: card.issue.goal }, decision, card.human_review), githubWorkExecutionContext(db, issue.id)].filter(Boolean).join("\n"),
      reasoningEffort: selection.reasoning_effort,
      sandbox: selection.sandbox || project.sandbox,
      selectionReason: selection.selection_reason,
      serviceTier,
      serviceTierSource: issue.service_tier.trim() ? "issue" : serviceTier ? "project" : "standard",
      session: {
        provider: providerID,
        sessionId: previousRun.provider_session_id,
        ...(previousRun.provider_turn_id ? { turnId: previousRun.provider_turn_id } : {})
      }
    });
    await reconcileProviderOutcome({
      bus: runtime.bus,
      database: db,
      issueID: issue.id,
      issueRunID: newRun.id,
      providerID,
      providerRunID: result.runId
    });
    return mustGetIssue(db, issue.id);
  } catch (error) {
    if (isProviderInterruptedError(error)) return mustGetIssue(db, issue.id);
    const message = errorMessage(error);
    recordIssueEvent(db, issue.id, "issue.pi_acceptance_continuation_failed.v1", {
      card_fingerprint: card.fingerprint,
      error: message,
      run_id: newRun.id
    });
    if (ACTIVE_WRITER_ERROR.test(message)) {
      return requestUser(runtime, card, {
        ...decision,
        decision: "needs_user",
        rationale: `原会话正被桌面端或终端占用（already has an active writer），已停止自动续跑与重试，避免另开新会话。（原续跑原因：${decision.rationale}）`
      });
    }
    await reconcileProviderOutcome({
      bus: runtime.bus,
      database: db,
      issueID: issue.id,
      issueRunID: newRun.id,
      providerID,
      reportedOutcome: { outcome: "failed", reason: message }
    });
    return mustGetIssue(db, issue.id);
  }
}

export type ContinuationProgress = {
  // 自上次人工介入以来 PI 自动续跑的次数（含本次）；不随 PI 自评的 made_progress 清零。
  continuationCount: number;
  noProgressStreak: number;
};

export function recordContinuationProgress(
  db: RunnerDatabase,
  card: CompletionCard,
  decision: PiAcceptanceDecision
): ContinuationProgress {
  const events = listIssueEvents(db, card.issue.id, {
    limit: 500,
    types: [PI_CONTINUATION_PROGRESS_EVENT]
  });
  const existing = events.map((event) => ({ event, payload: objectValue(parseJson(event.payload)) }))
    .find(({ payload }) => cleanString(payload.card_fingerprint) === card.fingerprint);
  if (existing) {
    return {
      continuationCount: nonNegativeInteger(existing.payload.continuation_count),
      noProgressStreak: nonNegativeInteger(existing.payload.no_progress_streak)
    };
  }

  const previous = events.at(-1);
  const previousPayload = objectValue(parseJson(previous?.payload ?? ""));
  const sameSession = cleanString(previousPayload.provider_session_id) !== ""
    && cleanString(previousPayload.provider_session_id) === card.run.provider_session_id;
  const humanIntervened = card.human_review !== null
    && Date.parse(card.human_review.answered_at) > Date.parse(previous?.created_at ?? "");
  const priorStreak = sameSession && !humanIntervened
    ? nonNegativeInteger(previousPayload.no_progress_streak)
    : 0;
  const noProgressStreak = decision.progress.made_progress ? 0 : priorStreak + 1;
  // 执行者每轮补一点就能让 made_progress 为真（#996 连续 6 轮），总数只在人工介入后重置。
  const continuationCount = (humanIntervened ? 0 : nonNegativeInteger(previousPayload.continuation_count)) + 1;
  recordIssueEvent(db, card.issue.id, PI_CONTINUATION_PROGRESS_EVENT, {
    card_fingerprint: card.fingerprint,
    continuation_count: continuationCount,
    evidence_refs: decision.progress.evidence_refs,
    made_progress: decision.progress.made_progress,
    no_progress_streak: noProgressStreak,
    progress_summary: decision.progress.summary,
    provider_session_id: card.run.provider_session_id,
    run_id: card.run.id
  });
  return { continuationCount, noProgressStreak };
}

export function honorAcceptedDeliveryReview(
  db: RunnerDatabase,
  card: CompletionCard,
  decision: PiAcceptanceDecision
): PiAcceptanceDecision {
  const review = card.human_review;
  if (!new Set<PiAcceptanceDecision["decision"]>([
    "continue_same_session",
    "needs_user",
    "retry"
  ]).has(decision.decision)
    || review?.action !== "accept"
    || review.request.kind !== "acceptance"
    || review.request.question === "") {
    return decision;
  }
  recordIssueEvent(db, card.issue.id, PI_HUMAN_ACCEPTANCE_HONORED_EVENT, {
    attempted_decision: decision,
    card_fingerprint: card.fingerprint,
    reason: decision.decision === "retry"
      ? "accepted delivery review forbids a fresh execution Session for the same stated criteria"
      : decision.decision === "continue_same_session"
        ? "accepted delivery review forbids continuing execution for the same stated criteria"
        : "accepted delivery review closes its stated human-only criteria",
    request_id: review.request_id,
    revision: review.review_revision,
    run_id: review.origin_run_id || card.run.id
  });
  return {
    confidence: decision.confidence,
    decision: "accept",
    evidence_refs: [...new Set([...decision.evidence_refs, `human-review:${review.request_id}`])],
    progress: decision.progress,
    rationale: bt("b.runner.piAcceptanceRetry.3", { rationale: decision.rationale }),
    unmet_requirements: []
  };
}

export async function retryInNewSession(
  runtime: PiAcceptanceApplicationRuntime,
  card: CompletionCard,
  decision: PiAcceptanceDecision
): Promise<Issue> {
  const db = runtime.database;
  const issue = mustGetIssue(db, card.issue.id);
  // 人工同意后开启新的有界重试窗口；按事件 ID 划界，避免同秒回答或旧授权反复重置额度。
  const latestAnswer = listIssueEvents(db, issue.id, {
    limit: 1, types: ["issue.human_review_answered.v1"]
  }).at(-1);
  const answer = objectValue(parseJson(latestAnswer?.payload ?? ""));
  const approved = answer.action === "accept" && objectValue(answer.request_snapshot).kind === "decision";
  const automaticRetries = listIssueEvents(db, issue.id, {
    limit: 500,
    afterID: approved ? latestAnswer?.id : undefined,
    types: [PI_ACCEPTANCE_APPLIED_EVENT]
  }).filter((event) => cleanString(objectValue(parseJson(event.payload)).action) === "retry").length;
  if (automaticRetries >= MAX_AUTOMATIC_FRESH_SESSION_RETRIES) {
    return requestUser(runtime, card, {
      ...decision,
      decision: "needs_user",
      rationale: bt("b.runner.piAcceptanceRetry.4", { automaticRetries, rationale: decision.rationale }),
      unmet_requirements: [
        ...decision.unmet_requirements,
        bt("b.runner.piAcceptanceRetry.5")
      ]
    });
  }
  const project = getProject(db, issue.project_id);
  if (!project) throw new Error(`Project ${issue.project_id} not found`);
  const previousRun = listIssueRuns(db, issue.id).find((run) => run.id === card.run.id);
  const providerID = previousRun?.provider || project.provider;
  if (!isExecutorProviderId(providerID)) throw new Error(`unsupported provider for retry: ${providerID}`);
  if (previousRun?.provider_session_id) {
    const takeover = await desktopTakeoverReason(db, providerID, previousRun.provider_session_id, previousRun.finished_at || previousRun.started_at);
    if (takeover) {
      recordIssueEvent(db, issue.id, PI_ACCEPTANCE_DESKTOP_TAKEOVER_EVENT, {
        action: "retry",
        card_fingerprint: card.fingerprint,
        provider_session_id: previousRun.provider_session_id,
        reason: takeover
      });
      return requestUser(runtime, card, {
        ...decision,
        decision: "needs_user",
        rationale: `${takeover}（原重试原因：${decision.rationale}）`
      });
    }
  }
  // 远程项目的重试同样派回其节点。
  const provider = providersForProjectID(db, runtime.providers, issue.project_id)?.[providerID];
  if (!provider?.capabilities.includes("issue_execution")) {
    return requestUser(runtime, card, {
      ...decision,
      decision: "needs_user",
      rationale: bt("b.runner.piAcceptanceRetry.6", { providerID, rationale: decision.rationale })
    });
  }
  const reservation = db.transaction(() => {
    assertCurrentCard(db, card);
    const created = insertIssueRunRecord(db, issue.id);
    recordIssueEvent(db, issue.id, PI_ACCEPTANCE_APPLIED_EVENT, {
      action: "retry",
      card_fingerprint: card.fingerprint,
      decision,
      new_run_id: created.run_id,
      retried_from_run_id: card.run.id,
      status: "in_progress"
    });
    return created;
  }).immediate();
  const preparation = await prepareReservedIssueRun(db, reservation);
  if (preparation.status !== "ready") throw new Error("Run preparation claim was invalidated before provider retry");
  const run = preparation.run;
  const selection = resolveExecutorSelection(db, project, issue);
  const serviceTier = issue.service_tier.trim() || project.default_service_tier.trim();
  try {
    const result = await runIssueWithProvider(provider, {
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
      prompt: [retryPrompt({ ...issue, description: card.issue.goal }, decision, card.human_review), githubWorkExecutionContext(db, issue.id)].filter(Boolean).join("\n"),
      reasoningEffort: selection.reasoning_effort,
      sandbox: selection.sandbox || project.sandbox,
      selectionReason: selection.selection_reason,
      serviceTier,
      serviceTierSource: issue.service_tier.trim() ? "issue" : serviceTier ? "project" : "standard"
    });
    await reconcileProviderOutcome({
      bus: runtime.bus,
      database: db,
      issueID: issue.id,
      issueRunID: run.id,
      providerID,
      providerRunID: result.runId
    });
  } catch (error) {
    if (!isProviderInterruptedError(error)) await reconcileProviderOutcome({
      bus: runtime.bus,
      database: db,
      issueID: issue.id,
      issueRunID: run.id,
      providerID,
      reportedOutcome: { outcome: "failed", reason: errorMessage(error) }
    });
  }
  return mustGetIssue(db, issue.id);
}
