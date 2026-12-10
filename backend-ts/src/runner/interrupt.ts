import { type ExecutorProvider, type ExecutorProviderId, type SessionRef, asProviderId, type InterruptInput } from "../providers/types.ts";
import type { EventBus, AppEvent } from "../events/bus.ts";
import { type Issue, getIssue, listIssueRuns, listIssues } from "../db/repositories/issues.ts";
import { redactSensitiveText } from "../util/redact.ts";
import type { RunnerDatabase } from "../db/database.ts";
import { issueTimestamp } from "../db/repositories/issueCreate.ts";
import type { PreparedProviderMutation } from "../domain/run/lifecycleStore.ts";
import { prepareRunInterrupt, readRunRevision, completeRunInterrupt, failRunInterrupt } from "../domain/run/service.ts";
import { normalizeStatus } from "./recovery.ts";
import { getAgentSession } from "../db/repositories/agentSessions.ts";
import { providersForProjectID } from "../nodes/remoteExecution.ts";
import { cancelIssue, forceRetryIssue, requeueUnstartedIssueClaim, retryIssue, type IssueActionOptions } from "../db/repositories/issueActions.ts";
import { assertAutomaticWork } from "../domain/work/manualWork.ts";
import { bt } from "../i18n/text.ts";

export type InterruptRuntime = {
  bus?: Pick<EventBus, "publish">;
  interruptTimeoutMs?: number;
  providers?: Partial<Record<ExecutorProviderId, ExecutorProvider>>;
};

export type SessionInterruptResult = {
  interrupted: boolean;
  issue?: Issue;
};

export const DEFAULT_INTERRUPT_TIMEOUT_MS = 2000;

export const ISSUE_CANCEL_REASON = "issue_cancel";

export const ISSUE_RETRY_REASON = "issue_retry";

export const SESSION_INTERRUPT_REASON = "session_interrupt";

export function prepareLinkedRunInterrupt(
  db: RunnerDatabase,
  issue: Issue,
  session: SessionRef,
  reason: string
): PreparedProviderMutation & { lifecycle_event_id: string } {
  const run = issue.latest_run;
  if (!run) throw new Error(bt("b.runner.interrupt.1"));
  const attempt = db.sqlite.query<{
    attempt_id: string;
    provider: string;
    provider_invocation_ref: string;
    provider_session_id: string;
    provider_turn_id: string;
    revision: number;
  }, [string]>(`
    select attempt_id, revision, provider, provider_invocation_ref,
      provider_session_id, provider_turn_id
    from run_attempts where issue_run_id=? order by sequence desc limit 1
  `).get(run.id);
  if (!attempt) throw new Error(bt("b.runner.interrupt.2"));
  const runID = `xw:run:issue_runs:${run.id}` as const;
  const runRevision = readRunRevision(db, issue.id, runID);
  const eventID = interruptLifecycleEventID(attempt.attempt_id, reason, runRevision, attempt.revision);
  const prepared = prepareRunInterrupt(db, {
    attempt_id: attempt.attempt_id,
    audit: {
      actor: { id: "runner-interrupt", kind: "runner" },
      correlation_id: `issue:${issue.id}:${eventID}`,
      event_id: eventID,
      gate: {
        authority: "deterministic_policy",
        decision: "allow",
        policy_ref: "run-lifecycle:p03.04:interrupt"
      },
      occurred_at: issueTimestamp(),
      reason
    },
    expected_attempt_revision: attempt.revision,
    expected_revision: runRevision,
    issue_run_id: run.id,
    provider_ref: {
      invocation_ref: attempt.provider_invocation_ref || run.id,
      provider: attempt.provider || session.provider,
      session_ref: attempt.provider_session_id || session.sessionId,
      turn_ref: attempt.provider_turn_id || session.turnId
    },
    run_id: runID
  });
  return { ...prepared, lifecycle_event_id: eventID };
}

export function recordInterruptEvent(
  db: RunnerDatabase,
  issueID: number,
  type: string,
  session: SessionRef,
  reason: string,
  bus?: Pick<EventBus, "publish">
): void {
  recordEvent(db, issueID, type, {
    thread_id: session.sessionId,
    turn_id: session.turnId ?? "",
    reason
  }, bus, session);
}

export function recordInterruptFailed(
  db: RunnerDatabase,
  issueID: number,
  session: SessionRef,
  reason: string,
  error: string,
  bus?: Pick<EventBus, "publish">
): void {
  recordEvent(db, issueID, "issue.interrupt_failed", {
    thread_id: session.sessionId,
    turn_id: session.turnId ?? "",
    reason,
    error
  }, bus, session, error);
}

export function recordEvent(
  db: RunnerDatabase,
  issueID: number,
  type: string,
  payload: Record<string, string>,
  bus: Pick<EventBus, "publish"> | undefined,
  session: SessionRef,
  error = ""
): void {
  const createdAt = issueTimestamp();
  const payloadJSON = JSON.stringify(payload);
  db.sqlite.run(
    `insert into issue_events (issue_id, type, payload, created_at) values (?, ?, ?, ?)`,
    [issueID, type, payloadJSON, createdAt]
  );
  publish(bus, {
    id: lastInsertID(db),
    type,
    issueId: issueID,
    threadId: session.sessionId,
    turnId: session.turnId ?? "",
    error,
    payload: payloadJSON,
    created_at: createdAt
  });
}

export function publish(bus: Pick<EventBus, "publish"> | undefined, event: AppEvent): void {
  bus?.publish(event);
}

export function lastInsertID(db: RunnerDatabase): number {
  const row = db.sqlite.query<{ id: number }, []>("select last_insert_rowid() as id").get();
  return row?.id ?? 0;
}

export function mustGetIssue(db: RunnerDatabase, id: number): Issue {
  const issue = getIssue(db, id);
  if (!issue) throw new Error(bt("b.runner.interrupt.3"));
  return issue;
}

export function safeError(error: Error): string {
  return redactSensitiveText(error.message);
}

export function issueSessionRef(issue: Issue): SessionRef {
  const run = issue.latest_run;
  if (run?.provider_session_id) {
    const turnId = run.provider_turn_id || issue.codex_turn_id;
    return {
      // P5：合法 ID 直接使用（不再回退到 codex 的手写穷举）；非法 ID fail closed。
      provider: asProviderId(run.provider) as ExecutorProviderId,
      sessionId: run.provider_session_id,
      ...(turnId === "" ? {} : { turnId })
    };
  }
  if (issue.codex_thread_id !== "") return sessionRef(issue.codex_thread_id, issue.codex_turn_id);
  if (run?.provider) {
    return {
      provider: asProviderId(run.provider) as ExecutorProviderId,
      sessionId: ""
    };
  }
  return sessionRef("", "");
}

export function linkedSessionIsTerminal(db: RunnerDatabase, issue: Issue): boolean {
  const session = issueSessionRef(issue);
  if (session.sessionId === "") return false;
  const stored = getAgentSession(db, `${session.provider}:${session.sessionId}`);
  return stored ? TERMINAL_SESSION_STATUSES.has(normalizeStatus(stored.status)) : false;
}

export function reconcileTerminalSessionForRetry(
  db: RunnerDatabase,
  issue: Issue,
  runtime: InterruptRuntime
): void {
  const session = issueSessionRef(issue);
  const lifecycle = prepareLinkedRunInterrupt(db, issue, session, ISSUE_RETRY_REASON);
  if (!lifecycle.completed) completeRunInterrupt(db, lifecycle.lifecycle_event_id);
  recordInterruptEvent(
    db,
    issue.id,
    "issue.interrupt_skipped_terminal",
    session,
    ISSUE_RETRY_REASON,
    runtime.bus
  );
}

export const TERMINAL_SESSION_STATUSES = new Set([
  "aborted",
  "cancelled",
  "completed",
  "done",
  "error",
  "failed",
  "interrupted",
  "stopped"
]);

export async function interruptProviderTurn(
  db: RunnerDatabase,
  issueID: number,
  session: SessionRef,
  reason: string,
  runtime: InterruptRuntime
): Promise<Error | null> {
  const provider = runtime.providers?.[session.provider];
  if (!provider?.interrupt) {
    const error = new Error(`provider "${session.provider}" interrupt unavailable`);
    if (issueID > 0) recordInterruptFailed(db, issueID, session, reason, error.message, runtime.bus);
    return error;
  }
  const error = await interruptWithTimeout(provider, { session, reason }, runtime.interruptTimeoutMs);
  if (error && issueID > 0) {
    recordInterruptFailed(db, issueID, session, reason, safeError(error), runtime.bus);
  }
  return error;
}

export async function interruptWithTimeout(
  provider: Pick<ExecutorProvider, "interrupt">,
  input: InterruptInput,
  timeoutMs = DEFAULT_INTERRUPT_TIMEOUT_MS
): Promise<Error | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      provider.interrupt?.(input),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("provider interrupt timed out")), Math.max(1, timeoutMs));
      })
    ]);
    return null;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function linkedRunningIssue(db: RunnerDatabase, session: SessionRef): Issue | null {
  for (const issue of listIssues(db, { status: "in_progress" })) {
    const hydrated = issueWithLatestRun(db, issue);
    const run = hydrated.latest_run;
    if (run?.ended_at === "" && run.provider === session.provider && run.provider_session_id === session.sessionId) return hydrated;
    if (session.provider === "codex" && issue.codex_thread_id === session.sessionId && issue.codex_turn_id !== "") return hydrated;
  }
  return null;
}

export function issueWithLatestRun(db: RunnerDatabase, issue: Issue): Issue {
  if (issue.latest_run) return issue;
  const latest_run = listIssueRuns(db, issue.id).at(-1);
  return latest_run ? { ...issue, latest_run } : issue;
}

export function latestTurnID(db: RunnerDatabase, rawSessionID: string): string {
  const key = normalizeSessionKey(rawSessionID);
  const session = getAgentSession(db, key);
  return rawRefTurnID(session?.raw_ref);
}

export function rawRefTurnID(rawRef: string | undefined): string {
  if (!rawRef) return "";
  try {
    const parsed = JSON.parse(rawRef) as Record<string, unknown>;
    return typeof parsed.provider_turn_id === "string" ? parsed.provider_turn_id.trim() : "";
  } catch {
    return "";
  }
}

export function normalizeSessionKey(rawSessionID: string): string {
  const clean = rawSessionID.trim();
  return clean.includes(":") ? clean : `codex:${clean}`;
}

export function sessionRef(rawSessionID: string, turnID: string): SessionRef {
  const key = normalizeSessionKey(rawSessionID);
  const separator = key.indexOf(":");
  // P5：合法 Provider ID 直接通过（含未来新注册 adapter），不再白名单穷举；非法 ID fail closed。
  const provider = asProviderId(key.slice(0, separator)) as ExecutorProviderId;
  return { provider, sessionId: key.slice(separator + 1), ...(turnID === "" ? {} : { turnId: turnID }) };
}

export async function cancelIssueWithInterrupt(
  db: RunnerDatabase,
  issueID: number,
  projectRuntime: InterruptRuntime = {}
): Promise<Issue> {
  const issue = issueWithLatestRun(db, mustGetIssue(db, issueID));
  const runtime = issueProjectRuntime(db, issue, projectRuntime);
  if (shouldInterruptIssue(issue, runtime)) {
    await interruptLinkedIssue(db, issue, ISSUE_CANCEL_REASON, runtime);
  }
  return cancelIssue(db, issueID, ISSUE_CANCEL_REASON);
}

export async function interruptIssueForStatusTransition(
  db: RunnerDatabase,
  issueID: number,
  reason: string,
  projectRuntime: InterruptRuntime = {}
): Promise<Issue> {
  const issue = issueWithLatestRun(db, mustGetIssue(db, issueID));
  const runtime = issueProjectRuntime(db, issue, projectRuntime);
  if (!shouldInterruptIssue(issue, runtime)) return issue;
  const interrupted = await interruptLinkedIssue(db, issue, reason, runtime);
  if (!interrupted) throw new Error(bt("b.runner.interrupt.4"));
  return issue;
}

export async function retryIssueWithInterrupt(
  db: RunnerDatabase,
  issueID: number,
  options: IssueActionOptions = {},
  projectRuntime: InterruptRuntime = {}
): Promise<Issue> {
  const issue = issueWithLatestRun(db, mustGetIssue(db, issueID));
  const runtime = issueProjectRuntime(db, issue, projectRuntime);
  if (!isOpenRunningIssue(issue)) return retryIssue(db, issueID, options);
  assertAutomaticWork(issue);
  if (linkedSessionIsTerminal(db, issue)) {
    reconcileTerminalSessionForRetry(db, issue, runtime);
    return forceRetryIssue(db, issueID, options);
  }
  if (!shouldInterruptIssue(issue, runtime)) {
    if (hasDeferredStartupFailure(db, issue)) return requeueUnstartedIssueClaim(db, issueID);
    throw new Error(bt("b.runner.interrupt.5"));
  }
  const interrupted = await interruptLinkedIssue(db, issue, ISSUE_RETRY_REASON, runtime);
  if (!interrupted) throw new Error(bt("b.runner.interrupt.6"));
  return forceRetryIssue(db, issueID, options);
}

export function hasDeferredStartupFailure(db: RunnerDatabase, issue: Issue): boolean {
  const run = issue.latest_run;
  if (!run || run.provider_session_id !== "" || run.provider_turn_id !== "") return false;
  const row = db.sqlite.query<{ count: number }, [number, string]>(`
    select count(*) as count from issue_events
    where issue_id=? and type='issue.provider_deferred' and created_at>=?
  `).get(issue.id, run.started_at);
  return (row?.count ?? 0) > 0;
}

export async function interruptSession(
  db: RunnerDatabase,
  rawSessionID: string,
  runtime: InterruptRuntime = {}
): Promise<SessionInterruptResult> {
  const session = sessionRef(rawSessionID, latestTurnID(db, rawSessionID));
  const linked = linkedRunningIssue(db, session);
  if (linked) {
    const interrupted = await interruptLinkedIssue(db, linked, SESSION_INTERRUPT_REASON, issueProjectRuntime(db, linked, runtime));
    return { interrupted };
  }
  // 远程项目的交互式会话在其节点上中断。
  runtime = sessionProjectRuntime(db, session, runtime);
  // P5：无 turn（messageRef）时无法定位 active invocation；仅当 Provider 声明 session-level
  // interrupt（interrupt 方法存在）才继续，否则 fail closed 跳过（避免误中断）。
  const provider = runtime.providers?.[session.provider];
  // 兼容已迁移前的 Provider：历史契约以存在 interrupt 方法表示 session-level；
  // 只有显式声明 turn scope 时才要求 turn id。Pi 声明 active，可中断独占 transport。
  if (!session.turnId && (!provider?.interrupt || provider.interruptScope === "turn")) {
    return { interrupted: false };
  }
  const error = await interruptProviderTurn(db, 0, session, SESSION_INTERRUPT_REASON, runtime);
  return { interrupted: !error };
}

/** 远程项目的运行在节点上，中断要发给该节点的 provider。 */
export function issueProjectRuntime(db: RunnerDatabase, issue: Issue, runtime: InterruptRuntime): InterruptRuntime {
  const providers = providersForProjectID(db, runtime.providers, issue.project_id);
  return providers === runtime.providers ? runtime : { ...runtime, providers };
}

export function sessionProjectRuntime(db: RunnerDatabase, session: SessionRef, runtime: InterruptRuntime): InterruptRuntime {
  const projectID = getAgentSession(db, `${session.provider}:${session.sessionId}`)?.project_id ?? "";
  const providers = providersForProjectID(db, runtime.providers, projectID);
  return providers === runtime.providers ? runtime : { ...runtime, providers };
}

export function shouldInterruptIssue(issue: Issue, runtime: InterruptRuntime): boolean {
  if (!isOpenRunningIssue(issue)) return false;
  const run = issue.latest_run;
  if (!run) return false;
  const provider = runtime.providers?.[run.provider as ExecutorProviderId];
  if (!provider?.interrupt) return false;
  if (provider.interruptScope === "active") return true;
  const sessionID = run.provider_session_id || issue.codex_thread_id;
  const turnID = run.provider_turn_id || issue.codex_turn_id;
  if (provider.interruptScope === "session") return sessionID !== "";
  return sessionID !== "" && turnID !== "";
}

export function isOpenRunningIssue(issue: Issue): boolean {
  return issue.status === "in_progress" && Boolean(issue.latest_run && issue.latest_run.ended_at === "");
}

export async function interruptLinkedIssue(
  db: RunnerDatabase,
  issue: Issue,
  reason: string,
  runtime: InterruptRuntime
): Promise<boolean> {
  const session = issueSessionRef(issue);
  const lifecycle = prepareLinkedRunInterrupt(db, issue, session, reason);
  if (!lifecycle.should_invoke) return lifecycle.completed;
  recordInterruptEvent(db, issue.id, "issue.interrupt_requested", session, reason, runtime.bus);
  const error = await interruptProviderTurn(db, issue.id, session, reason, runtime);
  if (error) {
    failRunInterrupt(db, lifecycle.lifecycle_event_id, error);
    return false;
  }
  completeRunInterrupt(db, lifecycle.lifecycle_event_id);
  recordInterruptEvent(db, issue.id, "issue.interrupted", session, reason, runtime.bus);
  return true;
}

export function interruptLifecycleEventID(
  attemptID: string,
  reason: string,
  runRevision: number,
  attemptRevision: number
): string {
  return `run-interrupt:${attemptID}:${reason}:r${runRevision}:a${attemptRevision}`;
}
