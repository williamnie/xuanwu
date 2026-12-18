import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodexExecutorProvider } from "../providers/codex/provider.ts";
import { FakeCodexIssueAdapter, FakeCodexEventSource } from "../providers/codex/providerTestFixtures.ts";
import { createIssueLogPersistence } from "./issueLogBuffer.ts";
import { persistRuntimeEvent, providerEventSink } from "./providerRuntimeEvents.ts";
import { recordRemoteRunStart } from "../db/repositories/remoteRuns.ts";
import type { ProviderEvent } from "../providers/types.ts";
import { expect, test } from "bun:test";
import { codexNotifications, runtimeFixture, fakeProvider } from "./providerRuntimeTestFixtures.ts";
import { session, costEvent, withRunLogDebug } from "./issueLogPersistenceTestFixtures.ts";
import { listAgentTurnsByRun } from "../db/repositories/agentTurns.ts";
import { listIssueRuns } from "../db/repositories/issues.ts";
import { recoverInProgressIssues } from "./recovery.ts";
import { createIssueRun } from "../db/repositories/issueRuns.ts";
import { normalizeCodexEvent } from "../providers/codex/events.ts";

const notification = (method: string, extra: Record<string, unknown> = {}, turnId = session.turnId) => ({
  method, params: { threadId: session.sessionId, turnId, ...extra }
});
const item = (value: Record<string, unknown>) => notification("item/completed", { item: value });
const start = () => notification("turn/started", { turn: { id: session.turnId } });
const end = (status = "completed", turnId = session.turnId) => notification("turn/completed", { turn: { id: turnId, status } }, turnId);

test("codex runtime writes one row per turn with associations, summaries and usage", async () => {
  const f = await runtimeFixture();
  await f.run(codexNotifications(session.sessionId, session.turnId, () => [
    notification("thread/started", { thread: { cwd: "/tmp/project", gitInfo: { branch: "feature" } } }),
    start(),
    item({ id: "cmd", type: "commandExecution", command: "bun test", exitCode: 0, durationMs: 42, aggregatedOutput: "ok" }),
    item({ id: "patch", type: "fileChange", changes: [{ path: "a.ts", diff: "--- a/a.ts\n+++ b/a.ts\n@@ -1 +1,2 @@\n-old\n+new\n+more" }] }),
    item({ id: "msg1", type: "agentMessage", text: "earlier" }),
    item({ id: "msg2", type: "agentMessage", text: "password=supersecret " + "中".repeat(4100) }),
    notification("thread/tokenUsage/updated", { tokenUsage: { last: { inputTokens: 4, outputTokens: 2, totalTokens: 6 }, total: { totalTokens: 100 } } }),
    end(), end(), end("failed", "second")
  ]));
  const run = listIssueRuns(f.db, f.issueId).at(-1)!;
  const rows = listAgentTurnsByRun(f.db, run.id);
  expect(rows).toHaveLength(2);
  const row = rows.find(row => row.turn_id === session.turnId)!;
  expect(row).toMatchObject({ origin: "core_run", provider: "codex", run_id: run.id, issue_id: f.issueId,
    attempt_id: `xw:run:issue_runs:${run.id}~attempt:1`, session_id: session.sessionId, cwd: "/tmp/project", branch: "feature", status: "completed" });
  expect(row.final_message).not.toContain("supersecret");
  expect(Array.from(row.final_message)).toHaveLength(4000);
  expect(JSON.parse(row.commands_json)).toEqual([{ command: "bun test", exit_code: 0, duration_ms: 42, output_tail: "ok" }]);
  expect(JSON.parse(row.files_changed_json)).toEqual([{ path: "a.ts", additions: 2, deletions: 1 }]);
  expect(JSON.parse(row.usage_json)).toMatchObject({ inputTokens: 4, outputTokens: 2, totalTokens: 6 });
  expect(rows.find(row => row.turn_id === "second")?.status).toBe("failed");
});

for (const exitCode of [0, 1]) {
  test(`command exit ${exitCode} retains a UTF-8 byte bounded tail and deduplicates items`, async () => {
    const f = await runtimeFixture();
    const command = item({ id: "cmd", type: "commandExecution", command: "echo", exitCode, durationMs: 2, aggregatedOutput: "中".repeat(5000) + "END" });
    await f.run(codexNotifications(session.sessionId, session.turnId, () => [start(), command, command, end()]));
    const rows = listAgentTurnsByRun(f.db, listIssueRuns(f.db, f.issueId).at(-1)!.id);
    expect(rows).toHaveLength(1);
    const commands = JSON.parse(rows[0]!.commands_json);
    expect(commands).toHaveLength(1);
    const output = commands[0].output_tail;
    expect(output).toStartWith("…（前面省略）");
    expect(output).toEndWith("END");
    expect(output).not.toContain("�");
    expect(Buffer.byteLength(output)).toBeLessThanOrEqual(exitCode === 0 ? 2048 : 8192);
    expect(Buffer.byteLength(output)).toBeGreaterThan((exitCode === 0 ? 2048 : 8192) - 3);
  });
}

test("startup recovery interrupts unfinished codex turns", async () => {
  const f = await runtimeFixture();
  const run = createIssueRun(f.db, f.issueId);
  const sink = providerEventSink({ database: f.db, issueId: f.issueId, issueRunId: run.id, projectId: "demo", cwd: "/tmp/project", prompt: "input" }, run.id, 1);
  sink.push(normalizeCodexEvent(start()));
  sink.push(costEvent(42));
  await sink.flush();
  expect(listAgentTurnsByRun(f.db, run.id)[0]?.status).toBe("running");
  await recoverInProgressIssues({ database: f.db });
  expect(listAgentTurnsByRun(f.db, run.id)[0]?.status).toBe("interrupted");
});

for (const mode of ["normal", "debug"] as const) {
  test(`debug environment restores legacy issue.log for Issue ${mode} mode`, () => withRunLogDebug(async () => {
    const actual = await runtimeFixture(mode);
    const baseline = await runtimeFixture(mode);
    const actualRun = createIssueRun(actual.db, actual.issueId);
    const baselineRun = createIssueRun(baseline.db, baseline.issueId);
    const input = { database: actual.db, issueId: actual.issueId, projectId: "demo", cwd: "/tmp/project", prompt: "input" };
    const events = [start(),
      notification("item/agentMessage/delta", { itemId: "m", delta: "hello" }),
      item({ id: "m", type: "agentMessage", text: "hello" }),
      item({ id: "cmd", type: "commandExecution", command: "bun test", exitCode: 1, status: "failed", aggregatedOutput: "failed" }),
      end()
    ].map(normalizeCodexEvent);
    const original = structuredClone(events);
    const sink = providerEventSink(input, actualRun.id, 1);
    const persisted: ProviderEvent[] = [];
    const legacy = createIssueLogPersistence(event => { persisted.push(event); }, { mode: "debug" });
    for (const event of events) { sink.push(event); legacy.push(event); }
    legacy.flush();
    await sink.flush();
    for (const event of persisted) await persistRuntimeEvent({ ...input, database: baseline.db, issueId: baseline.issueId }, event, baselineRun.id, 1);
    const logs = (db: typeof actual.db) => db.sqlite.query<{ payload: string }, []>(
      "select payload from issue_events where type='issue.log' order by id"
    ).all().map(row => JSON.parse(row.payload));
    expect(logs(actual.db)).toEqual(logs(baseline.db));
    expect(events).toEqual(original);
    expect(listAgentTurnsByRun(actual.db, actualRun.id)).toHaveLength(1);
    expect(listAgentTurnsByRun(baseline.db, baselineRun.id)).toHaveLength(0);
    const completed = listAgentTurnsByRun(actual.db, actualRun.id);
    await recoverInProgressIssues({ database: actual.db });
    expect(listAgentTurnsByRun(actual.db, actualRun.id)).toEqual(completed);
  }));
}

test("claude events continue writing logs without agent turns", async () => {
  const f = await runtimeFixture();
  await f.run(fakeProvider("claude", (_input, emit) => {
    emit({ type: "text", text: "hello", session: { ...session, provider: "claude" }, raw: { method: "item/completed" } });
    return { runId: "claude-run", session: { ...session, provider: "claude" } };
  }));
  const run = listIssueRuns(f.db, f.issueId).at(-1)!;
  expect(listAgentTurnsByRun(f.db, run.id)).toHaveLength(0);
  expect(f.db.sqlite.query("select 1 from issue_events where type='issue.log'").get()).toBeTruthy();
});

test("remote reattach keeps active turn running and completed replay remains unique", async () => {
  const f = await runtimeFixture();
  const run = createIssueRun(f.db, f.issueId);
  recordRemoteRunStart(f.db, { issue_id: f.issueId, issue_run_id: run.id, node_id: "node-test", project_id: "demo", provider: "codex", run_ref: "remote" });
  const input = { database: f.db, issueId: f.issueId, projectId: "demo", cwd: "node://node_test:/remote/project", prompt: "input" };
  const sink = providerEventSink(input, run.id, 1);
  sink.push(normalizeCodexEvent(start()));
  await sink.flush();
  await recoverInProgressIssues({ database: f.db });
  expect(listAgentTurnsByRun(f.db, run.id)[0]).toMatchObject({ node_id: "node-test", status: "running", cwd: "/remote/project" });
  const reattached = providerEventSink(input, run.id, 1);
  reattached.push(normalizeCodexEvent(end()));
  await reattached.flush();
  const completed = listAgentTurnsByRun(f.db, run.id);
  const replayed = providerEventSink(input, run.id, 1);
  replayed.push(normalizeCodexEvent(end()));
  await replayed.flush();
  expect(listAgentTurnsByRun(f.db, run.id)).toEqual(completed);
  expect(completed).toHaveLength(1);
  expect(completed[0]?.status).toBe("completed");
});

test("native codex adapter start and asynchronous terminal events persist through the runner sink", async () => {
  const f = await runtimeFixture();
  const run = createIssueRun(f.db, f.issueId);
  // 标签构建处于 detached HEAD，用独立仓库验证分支回填。
  const cwd = mkdtempSync(join(tmpdir(), "xuanwu-codex-branch-"));
  execFileSync("git", ["init", "-q", "-b", "fixture-branch", cwd]);
  const input = { database: f.db, issueId: f.issueId, projectId: "demo", cwd, prompt: "input" };
  const sink = providerEventSink(input, run.id, 1);
  const source = new FakeCodexEventSource();
  let terminalObserved!: () => void;
  const terminal = new Promise<void>(resolve => { terminalObserved = resolve; });
  const provider = new CodexExecutorProvider(new FakeCodexIssueAdapter(), "instructions", source);
  await provider.run({ ...input, onEvent(event) {
    sink.push(event);
    if (event.raw?.method === "turn/completed") terminalObserved();
  } });
  await sink.flush();
  expect(listAgentTurnsByRun(f.db, run.id)[0]).toMatchObject({ status: "running", turn_id: "turn-1" });
  const emit = (method: string, extra: Record<string, unknown>) => source.emit(normalizeCodexEvent({
    method, params: { threadId: "thread-1", turnId: "turn-1", ...extra }
  }));
  emit("item/completed", { item: { id: "dynamic", type: "dynamicToolCall", tool: "exec",
    arguments: 'await tools.exec_command({"cmd":"bun test"})', durationMs: 23,
    contentItems: [{ type: "inputText", text: "Script completed\nOutput:\nok" }] } });
  emit("item/completed", { item: { id: "reply", type: "agentMessage", text: "done" } });
  emit("turn/completed", { turn: { id: "turn-1", status: "completed" } });
  await terminal;
  await sink.flush();
  const rows = listAgentTurnsByRun(f.db, run.id);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ status: "completed", final_message: "done" });
  expect(rows[0]!.branch).toBe("fixture-branch");
  expect(JSON.parse(rows[0]!.commands_json)).toEqual([{
    command: "bun test", exit_code: 0, duration_ms: 23, output_tail: "Script completed\nOutput:\nok"
  }]);
});

test("long final messages keep the closing report and outcome marker", async () => {
  const { boundedFinalMessage } = await import("./codexAgentTurns.ts");
  const text = `${"开头".repeat(3000)}\n测试：12 pass\nRUNNER_OUTCOME: completed`;
  const bounded = boundedFinalMessage(text);
  expect(Array.from(bounded).length).toBeLessThan(4100);
  expect(bounded.startsWith("开头")).toBe(true);
  expect(bounded).toContain("（中间省略）");
  expect(bounded.endsWith("RUNNER_OUTCOME: completed")).toBe(true);
  expect(boundedFinalMessage("短汇报")).toBe("短汇报");
});
