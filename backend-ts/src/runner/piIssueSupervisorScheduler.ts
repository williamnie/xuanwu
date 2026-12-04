import { type PiSupervisorDecisionRuntimeResult, runPiSupervisorDecision } from "../pi/supervisor/issueSupervisorDecision.ts";
import { type IssueSupervisorRecoveryContext, buildIssueSupervisorRecoveryContextAsync } from "../pi/supervisor/issueSupervisorContext.ts";
import type { ExecutorProvider, ExecutorProviderId } from "../providers/types.ts";
import type { EventBus } from "../events/bus.ts";
import type { RunnerDatabase } from "../db/database.ts";
import { cleanString, isoSeconds as iso, errorMessage } from "../util/values.ts";
import { supervisorResultOutcome, refreshSupervisorProgressResult } from "./issueSupervisorProgressTracker.ts";
import { listIssueSupervisorEvents, createIssueSupervisorEvent, getPiSupervisor } from "../db/repositories/pi.ts";
import { providersForProjectID } from "../nodes/remoteExecution.ts";
import { reconcileCurrentProviderTurn } from "./providerSessionReconciliation.ts";
import { isTransientRecoveryDiagnosis } from "../pi/supervisor/recoveryDiagnosis.ts";
import { supervisorCandidateReady } from "../pi/supervisor/issueSupervisorSignalCollector.ts";
import { getIssue } from "../db/repositories/issues.ts";
import { ingestPiGuardianEvent } from "../pi/guardian/guardianEventIngest.ts";
import { getProject } from "../db/repositories/projects.ts";
import { sendContactMessage } from "../pi/contact/contactDelivery.ts";
import { bt } from "../i18n/text.ts";
import { applyIssueSupervisorDecisionActions } from "../pi/supervisor/issueSupervisorActions.ts";

export type PiIssueSupervisorSchedulerInput = {
  bus?: Pick<EventBus, "publish">;
  database: RunnerDatabase;
  limit?: number;
  now?: Date;
  providers?: Partial<Record<ExecutorProviderId, ExecutorProvider>>;
  runDecision?: (context: IssueSupervisorRecoveryContext) => Promise<PiSupervisorDecisionRuntimeResult>;
  staleAfterSeconds?: number;
};

export type PiIssueSupervisorSchedulerResult = {
  decisions: number;
  failed: number;
  scanned: number;
  signaled: number;
  skipped: number;
};

export type SupervisorTarget = {
  candidates: IssueSupervisorRecoveryContext["candidates"];
  context: IssueSupervisorRecoveryContext;
  issueID: number;
  projectID: string;
};

export type SupervisorDecisionSelection = PiSupervisorDecisionRuntimeResult & {
  recordDecision?: boolean;
};

export const activeSupervisorIssues = new Set<string>();

export const DEFAULT_LIMIT = 50;

export const DEFAULT_STALE_SECONDS = 5 * 60;

export const MAX_INVALID_DECISIONS_PER_EVIDENCE = 2;

const NOTIFY_AFTER_FAILURES = 3;
const MAX_FAILED_RECOVERY_WAIT_MS = 60 * 60_000;

export function invalidDecisionBudgetExhausted(db: RunnerDatabase, target: SupervisorTarget): boolean {
  const diagnosis = primaryDiagnosis(target.context);
  const evidenceAt = latestEvidenceTime(target.context);
  return listIssueSupervisorEvents(db, {
    eventTypes: ["decision_failed"],
    issueId: target.issueID
  }).filter((event) => {
    if (diagnosis !== "" && event.diagnosis_code !== diagnosis) return false;
    const createdAt = Date.parse(event.created_at);
    return Number.isFinite(createdAt) && (evidenceAt === 0 || createdAt >= evidenceAt);
  }).length >= MAX_INVALID_DECISIONS_PER_EVIDENCE;
}

export function recentDecisionExists(
  input: PiIssueSupervisorSchedulerInput,
  target: SupervisorTarget,
  now: Date
): boolean {
  return recentCompletedDecisionExists(input.database, target, now);
}

export function recentCompletedDecisionExists(db: RunnerDatabase, target: SupervisorTarget, now: Date): boolean {
  // Signals are intentionally excluded: only completed decision/action/result
  // rows participate in this dedupe check.
  const events = listIssueSupervisorEvents(db, {
    eventTypes: ["budget_exhausted", "decision", "decision_failed", "action", "result"],
    issueId: target.issueID
  });
  if (failedRecoveryHeld(events, target, now)) return true;
  const latestResult = latestSupervisorResult(events);
  if (latestResult === "no_progress" || latestResult === "failed") return false;
  const diagnosis = primaryDiagnosis(target.context);
  const retryAfter = readyRetryAfterTime(target.context);
  const threshold = retryAfter || latestEvidenceTime(target.context);
  const failedDecisionCooldown = now.getTime() -
    Math.max(30, numberValue(target.context.policy.cooldown_seconds) || 300) * 1_000;
  const matching = events.filter((event) => {
    if (!["budget_exhausted", "decision", "decision_failed", "action", "result"].includes(event.event_type)) return false;
    if (diagnosis !== "" && event.diagnosis_code !== diagnosis) return false;
    const createdAt = Date.parse(event.created_at);
    return Number.isFinite(createdAt) && (threshold === 0 || createdAt >= threshold);
  });
  const latestDecisionBoundary = [...matching].reverse().find((event) =>
    ["budget_exhausted", "decision", "decision_failed"].includes(event.event_type)
  );
  // A failed PI decision is a runtime fact, never an Issue outcome. Retry
  // after cooldown; once the repeated-invalid boundary is reached, let the
  // next scheduler pass re-enter PI immediately rather than sticking forever.
  if (latestDecisionBoundary?.event_type === "decision_failed") {
    if (invalidDecisionBudgetExhausted(db, target)) return false;
    return Date.parse(latestDecisionBoundary.created_at) >= failedDecisionCooldown;
  }
  return matching.some((event) => event.event_type !== "decision_failed");
}

/** 恢复动作连着失败：第一次马上再试，之后每次把间隔翻倍，最长 1 小时，免得一直空转花模型调用。 */
export function failedRecoveryHeld(events: ReturnType<typeof listIssueSupervisorEvents>, target: SupervisorTarget, now: Date): boolean {
  const failures = trailingFailures(events);
  if (failures < 2) return false;
  const base = Math.max(30, numberValue(target.context.policy.cooldown_seconds) || 300) * 1_000;
  const wait = Math.min(base * 2 ** Math.min(failures - 2, 10), MAX_FAILED_RECOVERY_WAIT_MS);
  return now.getTime() - Date.parse(events.filter((event) => event.event_type === "result").at(-1)!.created_at) < wait;
}

function trailingFailures(events: ReturnType<typeof listIssueSupervisorEvents>): number {
  const results = events.filter((event) => event.event_type === "result").reverse();
  const firstOther = results.findIndex((event) => supervisorResultOutcome(event) !== "failed");
  return firstOther < 0 ? results.length : firstOther;
}

/** 连着失败到第三次告诉用户一声，同一次运行只说一次；之后仍按拉长的间隔继续试。 */
function notifyStuckRecovery(db: RunnerDatabase, target: SupervisorTarget, now: Date): void {
  if (trailingFailures(listIssueSupervisorEvents(db, { eventTypes: ["result"], issueId: target.issueID })) < NOTIFY_AFTER_FAILURES) return;
  const issue = getIssue(db, target.issueID);
  if (!issue) return;
  sendContactMessage(db, {
    kind: "pi_user_notice", idempotencyKey: `recovery-stuck:${cleanString(target.context.latest_run?.id) || target.issueID}`, now,
    text: bt("b.runner.recoveryStuck", { id: issue.id, title: issue.title }), issueID: issue.id, projectID: issue.project_id
  });
}

export function latestSupervisorResult(events: ReturnType<typeof listIssueSupervisorEvents>): string {
  const result = [...events].reverse().find((event) => event.event_type === "result");
  return result ? supervisorResultOutcome(result) : "";
}

export function primaryDiagnosis(context: IssueSupervisorRecoveryContext): string {
  return cleanString(context.candidates.find((candidate) => candidate.exhausted)?.diagnosis_code) ||
    cleanString(context.candidates.find((candidate) => candidate.diagnosis_code === "provider_retry_after_ready")?.diagnosis_code) ||
    cleanString(context.candidates[0]?.diagnosis_code);
}

export function readyRetryAfterTime(context: IssueSupervisorRecoveryContext): number {
  for (const candidate of context.candidates) {
    if (candidate.diagnosis_code !== "provider_retry_after_ready") continue;
    const ms = Date.parse(cleanString(candidate.wait_until));
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

export function latestEvidenceTime(context: IssueSupervisorRecoveryContext): number {
  return Math.max(0, ...context.recent_events.map((event) => Date.parse(event.at)).filter(Number.isFinite));
}

export function boundedLimit(value: number): number {
  return Math.min(Math.max(Number.isFinite(value) ? Math.round(value) : DEFAULT_LIMIT, 1), DEFAULT_LIMIT);
}

export function numberValue(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : Number(value) || 0;
}

export function cooldownUntil(context: IssueSupervisorRecoveryContext, now: Date): string {
  const last = Date.parse(cleanString(context.recovery_history.last_action_at));
  const seconds = numberValue(context.policy.cooldown_seconds);
  if (!Number.isFinite(last) || seconds <= 0) return "";
  const until = new Date(last + seconds * 1_000);
  return until.getTime() > now.getTime() ? iso(until) : "";
}

export async function collectTargets(
  db: RunnerDatabase,
  now: Date,
  options: Pick<PiIssueSupervisorSchedulerInput, "limit" | "staleAfterSeconds" | "providers" | "bus">
): Promise<{ ready: SupervisorTarget[]; scanned: number; signaled: number }> {
  const issueIDs = scanIssueIDs(db, now, options.limit ?? DEFAULT_LIMIT);
  const staleAfterSeconds = options.staleAfterSeconds ?? DEFAULT_STALE_SECONDS;
  const ready: SupervisorTarget[] = [];
  let signaled = 0;
  for (const issueID of issueIDs) {
    const issue = getIssue(db, issueID);
    if (!issue) continue;
    let context = await buildIssueSupervisorRecoveryContextAsync(db, issueID, {
      includeWorkspaceGit: false,
      now,
      staleAfterSeconds
    });
    if (cleanString(context.policy.mode) === "off") continue;
    if (context.candidates.length > 0) {
      const provider = providersForProjectID(db, options.providers, issue.project_id)?.[String(context.latest_run?.provider) as ExecutorProviderId];
      const observed = await reconcileCurrentProviderTurn({ database: db, issueID, provider, bus: options.bus });
      if (!["unsupported", "interrupted"].includes(observed)) continue;
    }
    if (refreshSupervisorProgressResult({
      context,
      database: db,
      issueID,
      now,
      projectID: issue.project_id,
      staleAfterSeconds: options.staleAfterSeconds
    }) !== null) {
      context = await buildIssueSupervisorRecoveryContextAsync(db, issueID, {
        includeWorkspaceGit: false,
        now,
        staleAfterSeconds
      });
    }
    const dispatchableCandidates = context.candidates.filter((candidate) =>
      supervisorCandidateDispatchable(context, candidate, now, { staleAfterSeconds })
    );
    if (dispatchableCandidates.length > 0) signaled += 1;
    if (dispatchableCandidates.length === 0) continue;
    ready.push({
      candidates: dispatchableCandidates,
      context,
      issueID,
      projectID: issue.project_id
    });
  }
  return { ready, scanned: issueIDs.length, signaled };
}

export function supervisorCandidateDispatchable(
  context: IssueSupervisorRecoveryContext,
  candidate: IssueSupervisorRecoveryContext["candidates"][number],
  now: Date,
  options: Pick<PiIssueSupervisorSchedulerInput, "staleAfterSeconds">
): boolean {
  if (isTransientRecoveryDiagnosis(candidate.diagnosis_code) && cooldownBlocksCandidate(context, candidate, now)) return false;
  if (supervisorCandidateReady(context, candidate, now, { staleAfterSeconds: options.staleAfterSeconds })) return true;
  return candidate.diagnosis_code === "provider_retry_after_waiting" &&
    cleanString(candidate.source_event_type) !== "issue.retry_after_scheduled";
}

export function cooldownBlocksCandidate(
  context: IssueSupervisorRecoveryContext,
  candidate: IssueSupervisorRecoveryContext["candidates"][number],
  now: Date
): boolean {
  if (candidate.diagnosis_code === "provider_retry_after_ready" &&
    cleanString(context.recovery_history.last_action_type) === "issue.retry_after") return false;
  const until = Date.parse(cooldownUntil(context, now));
  return Number.isFinite(until) && until > now.getTime();
}

export function scanIssueIDs(db: RunnerDatabase, now: Date, limit: number): number[] {
  const nowText = iso(now);
  const recentFailedCutoff = iso(new Date(now.getTime() - 24 * 60 * 60 * 1000));
  return db.sqlite.query<{ id: number }, [string, string]>(`
    select distinct i.id from issues i
    left join issue_runs ir on ir.issue_id=i.id
    join project_pi_settings settings on settings.project_id=i.project_id
    join pi_agents supervisor on supervisor.id='runner-default' and supervisor.enabled=1
    where i.status not in ('done', 'cancelled') and (
      i.status='in_progress' or ir.ended_at='' or (i.auto_retry_next_at<>'' and i.auto_retry_next_at<=?)
      or (i.status='failed' and i.updated_at>=?)
    )
    order by i.updated_at asc, i.id asc limit ${boundedLimit(limit)}
  `).all(nowText, recentFailedCutoff).map((row) => row.id);
}

export function recordTarget(
  db: RunnerDatabase,
  target: SupervisorTarget,
  now: Date
): void {
  if (invalidDecisionBudgetExhausted(db, target)) {
    createIssueSupervisorEvent(db, {
      diagnosis_code: primaryDiagnosis(target.context),
      event_type: "decision_failed",
      issue_id: target.issueID,
      payload_json: {
        count: MAX_INVALID_DECISIONS_PER_EVIDENCE,
        message: "PI Supervisor repeatedly returned invalid decisions for the same evidence.",
        outcome: "pi_runtime_retrying",
        report_status: "invalid_decision_retry_boundary"
      },
      project_id: target.projectID,
      provider: cleanString(target.context.session.provider),
      provider_session_id: cleanString(target.context.session.provider_session_id),
      provider_turn_id: cleanString(target.context.session.provider_turn_id),
      run_id: cleanString(target.context.latest_run?.id)
    });
  }
  recordSignal(db, target, now);
}

export function recordSignal(db: RunnerDatabase, target: SupervisorTarget, now: Date): void {
  const candidate = target.candidates[0];
  createIssueSupervisorEvent(db, {
    diagnosis_code: cleanString(candidate?.diagnosis_code),
    event_type: "signal",
    issue_id: target.issueID,
    payload_json: { candidate, candidates: target.candidates },
    project_id: target.projectID,
    provider: cleanString(target.context.session.provider) || cleanString(target.context.provider_error?.provider),
    provider_error_category: cleanString(target.context.provider_error?.category),
    provider_session_id: cleanString(target.context.session.provider_session_id),
    provider_turn_id: cleanString(target.context.session.provider_turn_id),
    retry_after_at: cleanString(candidate?.wait_until),
    run_id: cleanString(target.context.latest_run?.id)
  });
}

export async function decideTarget(
  input: PiIssueSupervisorSchedulerInput,
  target: SupervisorTarget,
  now: Date
): Promise<SupervisorDecisionSelection> {
  if (input.runDecision) return input.runDecision(target.context);
  const agent = getPiSupervisor(input.database);
  if (!agent || agent.enabled !== 1) throw new Error("PI Supervisor Agent is missing or disabled");
  const project = getProject(input.database, target.projectID);
  if (!project) throw new Error(`PI Supervisor project is unavailable: ${target.projectID}`);
  return runPiSupervisorDecision({
    agent,
    context: target.context,
    database: input.database,
    now,
    project
  });
}

export function recordFailure(db: RunnerDatabase, target: SupervisorTarget, error: unknown, now: Date): void {
  const message = `PI Supervisor unavailable for issue #${target.issueID}: ${errorMessage(error)}`;
  createIssueSupervisorEvent(db, {
    decision: "pi_runtime_failed",
    diagnosis_code: primaryDiagnosis(target.context),
    event_type: "decision_failed",
    issue_id: target.issueID,
    payload_json: {
      error: errorMessage(error),
      recovery_message: message,
      supervisor_agent: { runnable: false, source: "pi_supervisor_runtime" }
    },
    project_id: target.projectID,
    provider: cleanString(target.context.session.provider) || cleanString(target.context.provider_error?.provider),
    provider_error_category: cleanString(target.context.provider_error?.category),
    provider_session_id: cleanString(target.context.session.provider_session_id),
    provider_turn_id: cleanString(target.context.session.provider_turn_id),
    run_id: cleanString(target.context.latest_run?.id)
  });
  ingestPiGuardianEvent(db, {
    eventType: "guardian.pi_supervisor.unavailable",
    idempotencyKey: `pi-supervisor-unavailable:${target.projectID}:${target.issueID}:${primaryDiagnosis(target.context)}`,
    issueID: target.issueID,
    normalizedPayload: {
      diagnosis_code: "pi_supervisor_unavailable",
      message,
      requires_user: false
    },
    projectID: target.projectID,
    severity: "watch",
    source: "pi_supervisor",
    sourceEventID: `supervisor:${target.projectID}:${target.issueID}:${iso(now)}`,
    status: "pending"
  });
}

export async function runPiIssueSupervisorSchedulerOnce(
  input: PiIssueSupervisorSchedulerInput
): Promise<PiIssueSupervisorSchedulerResult> {
  const now = input.now ?? new Date();
  const targets = await collectTargets(input.database, now, input);
  const result: PiIssueSupervisorSchedulerResult = {
    decisions: 0,
    failed: 0,
    scanned: targets.scanned,
    signaled: targets.signaled,
    skipped: 0
  };
  for (const target of targets.ready) {
    const key = `${target.projectID}:${target.issueID}`;
    if (activeSupervisorIssues.has(key)) {
      result.skipped += 1;
      continue;
    }
    activeSupervisorIssues.add(key);
    try {
      if (recentDecisionExists(input, target, now)) {
        result.skipped += 1;
        continue;
      }
      recordTarget(input.database, target, now);
      const decision = await decideTarget(input, target, now);
      result.decisions += 1;
      if (!decision.valid) {
        result.failed += 1;
        continue;
      }
      // PI 思考期间 Provider 可能已完成，不能依据旧摘要再发恢复或人工求助。
      // 远程项目的会话在节点上，经节点读取回合状态。
      const provider = providersForProjectID(input.database, input.providers, target.projectID)?.[String(target.context.latest_run?.provider) as ExecutorProviderId];
      const observed = await reconcileCurrentProviderTurn({
        database: input.database, issueID: target.issueID, provider, bus: input.bus
      });
      if (!["unsupported", "interrupted"].includes(observed)) {
        result.skipped += 1;
        continue;
      }
      await applyIssueSupervisorDecisionActions({
        bus: input.bus,
        context: target.context,
        database: input.database,
        decision: decision.decision,
        now,
        providers: input.providers,
        recordDecision: Boolean(input.runDecision) || decision.recordDecision === true
      });
      notifyStuckRecovery(input.database, target, now);
    } catch (error) {
      result.failed += 1;
      recordFailure(input.database, target, error, now);
    } finally {
      activeSupervisorIssues.delete(key);
    }
  }
  return result;
}
