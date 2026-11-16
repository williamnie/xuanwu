import { afterEach, expect, setSystemTime, test } from "bun:test";
import { runtimeFixture } from "./providerRuntimeTestFixtures.ts";
import { providerEventSink } from "./providerRuntime.events.ts";
import { createIssueRun } from "../db/repositories/issueRuns.ts";
import { normalizeCodexEvent } from "../providers/codex/events.ts";
import { observeActiveRunsWithoutProgress } from "./activeRunProgressWatch.ts";
import { rebuildRunProgressProjection } from "../db/repositories/runProgress.ts";
import { observeSessionProgress } from "../pi/runnerTools/sessionObserver.ts";
import { eventErrors } from "../pi/reports/projectSnapshotErrors.ts";
import { providerReportedOutcome } from "./providerOutcome.ts";
import { normalizedRunEvent } from "../providers/runEvents.ts";
import { createIssueLogPersistence as legacyPersistence } from "./issueLogPersistence.buffer.ts";
import { recordIssueLogEvent } from "../db/repositories/issueEvents.ts";
import { runtimeEvidenceCorrelation } from "./providerRuntime.persistence.ts";

const session = { provider: "codex" as const, sessionId: "progress-thread", turnId: "progress-turn" };
const now = new Date("2026-11-16T12:00:00Z");
afterEach(() => setSystemTime());

async function fixture(mirrorLegacy = false) {
  setSystemTime(new Date("2026-11-16T11:00:00Z"));
  const f = await runtimeFixture("normal");
  const run = createIssueRun(f.db, f.issueId);
  const legacy = legacyPersistence(event => recordIssueLogEvent(f.db, f.issueId, event, runtimeEvidenceCorrelation(event, run.id, 1)), { mode: "normal" });
  const sink = providerEventSink({ database: f.db, issueId: f.issueId, projectId: "demo", cwd: "/tmp/project", prompt: "input",
    onRuntimeEvent: mirrorLegacy ? event => legacy.push(event) : undefined }, run.id, 1);
  let sequence = 0;
  const emit = (method: string, extra: Record<string, unknown> = {}) => sink.push(normalizeCodexEvent({
    method, params: { threadId: session.sessionId, turnId: session.turnId, ...extra }
  }));
  emit("turn/started", { turn: { id: session.turnId } });
  const command = (minute: number, exitCode = 1) => {
    setSystemTime(new Date(`2026-11-16T11:${minute}:00Z`));
    emit("item/completed", { item: { id: `cmd-${sequence++}`, type: "commandExecution", command: "bun test", status: exitCode ? "failed" : "completed", exitCode, aggregatedOutput: "command result" } });
  };
  const removeLogs = () => f.db.sqlite.run("delete from issue_events where type='issue.log'");
  return { ...f, run, sink, emit, command, removeLogs };
}

test("active Codex reads preserve command windows without logs", async () => {
  const f = await fixture();
  for (const minute of [10, 11, 12, 13, 45, 46, 47, 48]) f.command(minute);
  await f.sink.flush();
  f.removeLogs();
  expect(observeActiveRunsWithoutProgress(f.db, { now })).toMatchObject([
    { command_count: 4, failed_command_count: 4, repeated_count: 4 }
  ]);
});

test("success after repeated failures still resolves the loop without logs", async () => {
  const f = await fixture();
  for (const minute of [45, 46, 47, 48]) f.command(minute);
  await f.sink.flush();
  f.removeLogs();
  expect(observeActiveRunsWithoutProgress(f.db, { now })).toHaveLength(1);
  f.db.sqlite.run("delete from issue_events where type='run.active_no_progress_observed.v1'");
  f.command(49, 0);
  await f.sink.flush();
  f.removeLogs();
  expect(observeActiveRunsWithoutProgress(f.db, { now })).toEqual([]);
});

test("completed turn retains repeated file event counts and command times", async () => {
  const f = await fixture();
  for (const minute of [10, 45, 46, 47, 48]) f.command(minute);
  for (let index = 0; index < 2; index++) f.emit("item/completed", {
    item: { id: `patch-${index}`, type: "fileChange", changes: [{ path: "same.ts", diff: "+line" }] }
  });
  f.emit("turn/completed", { turn: { id: session.turnId, status: "completed" } });
  await f.sink.flush();
  f.db.sqlite.run("update issue_runs set status='in_progress', ended_at='' where id=?", [f.run.id]);
  f.removeLogs();
  expect(observeActiveRunsWithoutProgress(f.db, { now })).toMatchObject([
    { command_count: 4, file_change_count: 2, repeated_count: 4 }
  ]);
});

test("progress and Supervisor recent summaries survive removal of Codex logs", async () => {
  const f = await fixture();
  f.command(45, 0);
  await f.sink.flush();
  const runID = `xw:run:issue_runs:${f.run.id}` as const;
  const before = rebuildRunProgressProjection(f.db, runID, { now });
  const sessionBefore = observeSessionProgress(f.db, `codex:${session.sessionId}`);
  f.removeLogs();
  const after = rebuildRunProgressProjection(f.db, runID, { now });
  expect(after?.latest?.summary).toBe(before?.latest?.summary);
  expect(after?.provider_phase).toBe(before?.provider_phase);
  expect(after?.updated_at).toBe(before?.updated_at);
  expect(observeSessionProgress(f.db, `codex:${session.sessionId}`).summary).toBe(sessionBefore.summary);
});

for (const kind of ["approval_requested", "approval_resolved", "error"] as const) {
  test(`Codex ${kind} facts survive without issue.log`, async () => {
    const f = await fixture();
    setSystemTime(new Date("2026-11-16T11:45:00Z"));
    const outcome = kind === "error" ? "interrupted" : kind === "approval_requested" ? "waiting_approval" : "running";
    f.sink.push({ provider: "codex", session, type: kind, error: kind === "error" ? "provider interrupted" : undefined,
      runEvent: normalizedRunEvent({ provider: "codex", session, kind, outcome, method: kind }) });
    await f.sink.flush();
    f.removeLogs();
    const progress = rebuildRunProgressProjection(f.db, `xw:run:issue_runs:${f.run.id}`, { now });
    expect(progress?.provider_phase).toBe(outcome);
    if (kind === "approval_requested") expect(progress?.stalled.detected).toBe(false);
    if (kind === "error") expect(eventErrors(f.db, "demo").some(error => error.message.includes("provider interrupted"))).toBe(true);
  });
}

test("completed Codex reply remains outcome evidence without a marker event or logs", async () => {
  const f = await fixture();
  f.emit("item/completed", { item: { id: "reply", type: "agentMessage", text: "RUNNER_OUTCOME: needs_user | permission" } });
  f.emit("turn/completed", { turn: { id: session.turnId, status: "completed" } });
  await f.sink.flush();
  f.removeLogs();
  f.db.sqlite.run("delete from issue_events where type='issue.runner_outcome'");
  expect(providerReportedOutcome(f.db, f.issueId, f.run.id)).toEqual({ outcome: "needs_user", reason: "permission" });
});

test("commands exactly at the window boundary are counted", async () => {
  const f = await fixture();
  for (let index = 0; index < 4; index++) f.command(40);
  await f.sink.flush();
  f.removeLogs();
  expect(observeActiveRunsWithoutProgress(f.db, { now })).toMatchObject([{ command_count: 4 }]);
});

test("new turn after flush remains visible while completed snapshots survive a reader restart", async () => {
  const f = await fixture();
  f.command(45, 0);
  f.emit("turn/completed", { turn: { id: session.turnId, status: "completed" } });
  await f.sink.flush();
  f.removeLogs();
  const restarted = { ...f.db };
  const progress = rebuildRunProgressProjection(restarted, `xw:run:issue_runs:${f.run.id}`, { now });
  expect(progress?.provider_phase).toBe("succeeded");
  expect(progress?.latest?.summary).toBe("completed");
  expect(observeSessionProgress(restarted, `codex:${session.sessionId}`).recent_events.some(event => event.summary.includes("command result"))).toBe(true);
});

test("facts with identical timestamps retain approval ordering after losing memory", async () => {
  const f = await fixture();
  setSystemTime(new Date("2026-11-16T11:45:00Z"));
  for (const kind of ["approval_requested", "approval_resolved"] as const) {
    f.sink.push({ provider: "codex", session, type: kind,
      runEvent: normalizedRunEvent({ provider: "codex", session, kind,
        outcome: kind === "approval_requested" ? "waiting_approval" : "running", method: kind }) });
  }
  await f.sink.flush();
  f.removeLogs();
  expect(rebuildRunProgressProjection({ ...f.db }, `xw:run:issue_runs:${f.run.id}`, { now })?.provider_phase).toBe("running");
});

test("failed terminal fact supplies the terminal phase and project error after restart", async () => {
  const f = await fixture();
  f.sink.push({ provider: "codex", session, type: "error", error: "connection failed",
    runEvent: normalizedRunEvent({ provider: "codex", session, kind: "error", outcome: "failed", method: "error" }) });
  await f.sink.flush();
  f.removeLogs();
  const restarted = { ...f.db };
  expect(rebuildRunProgressProjection(restarted, `xw:run:issue_runs:${f.run.id}`, { now })?.provider_phase).toBe("failed");
  expect(eventErrors(restarted, "demo").some(error => error.message === "connection failed")).toBe(true);
});

test("Codex turn readers match legacy progress, watch counts and recent summaries", async () => {
  const f = await fixture(true);
  for (const minute of [10, 45, 46, 47, 48]) {
    f.command(minute);
    await f.sink.flush();
  }
  for (let index = 0; index < 2; index++) {
    f.emit("item/completed", { item: { id: `file-${index}`, type: "fileChange", changes: [{ path: "same.ts", diff: "+x" }] } });
    await f.sink.flush();
  }
  const runID = `xw:run:issue_runs:${f.run.id}` as const;
  const migrated = rebuildRunProgressProjection(f.db, runID, { now });
  const migratedSession = observeSessionProgress(f.db, `codex:${session.sessionId}`);
  const migratedWatch = observeActiveRunsWithoutProgress(f.db, { now });
  f.db.sqlite.run("delete from issue_events where type='run.active_no_progress_observed.v1'");
  f.db.sqlite.run("delete from issue_events where type in ('run.telemetry_started.v1','run.provider_fact.v1')");
  const legacy = { ...f.db };
  const original = rebuildRunProgressProjection(legacy, runID, { now });
  expect(migrated?.provider_phase).toBe(original?.provider_phase);
  expect(migrated?.latest?.summary).toBe(original?.latest?.summary);
  expect(migrated?.replay).toEqual(original?.replay);
  expect(migrated?.stalled.detected).toBe(original?.stalled.detected);
  expect(migratedSession.summary).toBe(observeSessionProgress(legacy, `codex:${session.sessionId}`).summary);
  expect(migratedWatch).toEqual(observeActiveRunsWithoutProgress(legacy, { now }));
});

test("reattached terminal replay preserves the stored command window", async () => {
  const f = await fixture();
  for (const minute of [45, 46, 47, 48]) f.command(minute);
  f.emit("turn/completed", { turn: { id: session.turnId, status: "completed" } });
  await f.sink.flush();
  f.db.sqlite.run("update issue_runs set status='in_progress', ended_at='' where id=?", [f.run.id]);
  const sink = providerEventSink({ database: f.db, issueId: f.issueId, projectId: "demo", cwd: "/tmp/project", prompt: "" }, f.run.id, 1);
  sink.push(normalizeCodexEvent({ method: "turn/completed", params: { threadId: session.sessionId, turnId: session.turnId,
    turn: { id: session.turnId, status: "completed" } } }));
  await sink.flush();
  f.db.sqlite.run("update issue_runs set status='in_progress', ended_at='' where id=?", [f.run.id]);
  f.removeLogs();
  expect(observeActiveRunsWithoutProgress({ ...f.db }, { now })).toMatchObject([{ command_count: 4 }]);
});

test("terminal error completes the turn summary before dropping live state", async () => {
  const f = await fixture();
  f.command(45);
  f.sink.push({ provider: "codex", session, type: "error", error: "provider failed",
    runEvent: normalizedRunEvent({ provider: "codex", session, kind: "error", outcome: "failed", method: "error" }) });
  await f.sink.flush();
  expect(f.db.sqlite.query("select status from agent_turns where run_id=?").get(f.run.id)).toEqual({ status: "failed" });
  f.removeLogs();
  expect(observeSessionProgress({ ...f.db }, `codex:${session.sessionId}`).recent_events.some(event => event.summary.includes("command result"))).toBe(true);
});

test("a snapshot write failure rolls back the terminal turn write", async () => {
  const f = await fixture();
  f.command(45, 0);
  await f.sink.flush();
  f.db.sqlite.exec(`create trigger reject_progress before update of progress_json on agent_turns
    begin select raise(abort, 'fixture snapshot failure'); end`);
  f.emit("turn/completed", { turn: { id: session.turnId, status: "completed" } });
  await expect(f.sink.flush()).rejects.toThrow("fixture snapshot failure");
  expect(f.db.sqlite.query("select status from agent_turns where run_id=?").get(f.run.id)).toEqual({ status: "running" });
});

test("a sessionless error in the same second as progress remains authoritative", async () => {
  const f = await fixture();
  f.command(45, 0);
  f.sink.push({ provider: "codex", type: "error", error: "transport failed",
    runEvent: normalizedRunEvent({ provider: "codex", kind: "error", outcome: "failed", method: "runtime/error" }) });
  await f.sink.flush();
  f.removeLogs();
  expect(rebuildRunProgressProjection(f.db, `xw:run:issue_runs:${f.run.id}`)?.provider_phase).toBe("failed");
});

test("stored progress retains the source truncation indicator", async () => {
  const f = await fixture();
  f.command(45, 0);
  f.emit("turn/completed", { turn: { id: session.turnId, status: "completed" } });
  await f.sink.flush();
  f.db.sqlite.run(`update agent_turns set progress_json=json_set(progress_json,
    '$.progress.source_event_truncated', json('true')) where run_id=?`, [f.run.id]);
  f.removeLogs();
  expect(rebuildRunProgressProjection({ ...f.db }, `xw:run:issue_runs:${f.run.id}`)?.replay.source_event_truncated).toBe(true);
});

test("normal-mode usage summaries retain legacy progress counts across timestamps", async () => {
  const f = await fixture();
  for (const minute of [45, 46]) {
    setSystemTime(new Date(`2026-11-16T11:${minute}:00Z`));
    f.emit("thread/tokenUsage/updated", { tokenUsage: { total: { inputTokens: minute, outputTokens: 1, totalTokens: minute + 1 } } });
  }
  setSystemTime(new Date("2026-11-16T11:49:00Z"));
  f.emit("turn/completed", { turn: { id: session.turnId, status: "completed" } });
  await f.sink.flush();
  const runID = `xw:run:issue_runs:${f.run.id}` as const;
  const migrated = rebuildRunProgressProjection(f.db, runID);
  f.db.sqlite.run("delete from issue_events where type in ('run.telemetry_started.v1','run.provider_fact.v1')");
  expect(migrated?.replay).toEqual(rebuildRunProgressProjection({ ...f.db }, runID)?.replay);
});
