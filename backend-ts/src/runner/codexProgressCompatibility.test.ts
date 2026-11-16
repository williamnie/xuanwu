import { expect, test } from "bun:test";
import { runtimeFixture } from "./providerRuntimeTestFixtures.ts";
import { createIssueRun } from "../db/repositories/issueRuns.ts";
import { providerEventSink } from "./providerRuntime.events.ts";
import { normalizeCodexEvent } from "../providers/codex/events.ts";
import { rebuildRunProgressProjection } from "../db/repositories/runProgress.ts";
import { providerReportedOutcome } from "./providerOutcome.ts";
import { eventErrors } from "../pi/reports/projectSnapshotErrors.ts";
import { normalizedRunEvent } from "../providers/runEvents.ts";
import { observeSessionProgress } from "../pi/runnerTools/sessionObserver.ts";

for (const provider of ["codex", "claude"] as const) {
  test(`historical ${provider} Run retains progress, outcome and Supervisor log fallback`, async () => {
    const f = await runtimeFixture();
    const run = createIssueRun(f.db, f.issueId);
    const session = { provider, sessionId: "old-session", turnId: "old-turn" };
    const sink = providerEventSink({ database: f.db, issueId: f.issueId, projectId: "demo", cwd: "/tmp/project", prompt: "" }, run.id, 1);
    const event = normalizedRunEvent({ provider, session, kind: "progress", outcome: "running", method: "item/completed" });
    f.db.sqlite.run(`insert into issue_events (issue_id, type, payload, created_at) values (?, 'issue.log', ?, ?)`,
      [f.issueId, JSON.stringify({ provider, type: "text", text: "old progress", run_event: event }), new Date().toISOString()]);
    sink.push({ provider, session, type: "text", text: "connected", raw: { method: "turn/started" } });
    await sink.flush();
    expect(f.db.sqlite.query("select count(*) as count from issue_events where type='run.telemetry_started.v1'").get()).toEqual({ count: 0 });
    f.db.sqlite.run(`insert into issue_events (issue_id, type, payload, created_at) values (?, 'issue.log', ?, ?)`,
      [f.issueId, JSON.stringify({ provider, type: "error", text: "RUNNER_OUTCOME: failed | historical failure",
        runtime_evidence_correlation: { issue_run_id: run.id }, run_event: event }), new Date(Date.now() + 1000).toISOString()]);
    expect(rebuildRunProgressProjection(f.db, `xw:run:issue_runs:${run.id}`)?.latest?.summary).toBe("RUNNER_OUTCOME: failed | historical failure");
    expect(providerReportedOutcome(f.db, f.issueId, run.id)).toEqual({ outcome: "failed", reason: "historical failure" });
    expect(observeSessionProgress(f.db, `${provider}:old-session`).summary).toContain("historical failure");
    expect(eventErrors(f.db, "demo").some(error => error.message.includes("historical failure"))).toBe(true);
  });
}

test("normalized fact payloads omit raw provider bodies and survive reader reopen", async () => {
  const f = await runtimeFixture();
  const run = createIssueRun(f.db, f.issueId);
  const sink = providerEventSink({ database: f.db, issueId: f.issueId, projectId: "demo", cwd: "/tmp/project", prompt: "" }, run.id, 1);
  sink.push(normalizeCodexEvent({ method: "turn/started", params: { threadId: "s", turn: { id: "t" } } }));
  sink.push(normalizeCodexEvent({ method: "turn/completed", params: { threadId: "s", turn: { id: "t", status: "interrupted", privateRaw: "opaque-body" } } }));
  await sink.flush();
  const facts = f.db.sqlite.query<{ payload: string }, []>("select payload from issue_events where type='run.provider_fact.v1'").all();
  expect(facts.length).toBeGreaterThan(0);
  expect(facts.some(row => row.payload.includes("opaque-body"))).toBe(false);
  expect(facts.some(row => row.payload.includes('"raw_payload"'))).toBe(false);
  f.db.sqlite.run("delete from issue_events where type='issue.log'");
  expect(rebuildRunProgressProjection({ ...f.db }, `xw:run:issue_runs:${run.id}`)?.provider_phase).toBe("interrupted");
});

test("pre-migration Codex reattach retains the legacy reader and its command logs", async () => {
  const f = await runtimeFixture("normal");
  const run = createIssueRun(f.db, f.issueId);
  f.db.sqlite.run(`insert into issue_events (issue_id,type,payload,created_at) values (?,'issue.log',?,?)`,
    [f.issueId, JSON.stringify({ provider: "codex", type: "text", text: "old progress" }), new Date().toISOString()]);
  const sink = providerEventSink({ database: f.db, issueId: f.issueId, projectId: "demo", cwd: "/tmp/project", prompt: "" }, run.id, 1);
  sink.push(normalizeCodexEvent({ method: "item/completed", params: { threadId: "old-session", turnId: "old-turn",
    item: { id: "new-command", type: "commandExecution", command: "bun test new", exitCode: 0, aggregatedOutput: "ok" } } }));
  await sink.flush();
  expect(observeSessionProgress(f.db, "codex:old-session").recent_events.some(event => event.summary.endsWith(": ok"))).toBe(true);
  expect(f.db.sqlite.query("select count(*) as count from issue_events where type='issue.log'").get()).toEqual({ count: 2 });
});
