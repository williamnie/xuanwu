import { expect, test } from "bun:test";
import { runtimeFixture } from "../../runner/providerRuntimeTestFixtures.ts";
import { providerEventSink } from "../../runner/providerRuntime.events.ts";
import { createIssueRun } from "../../db/repositories/issueRuns.ts";
import { getRun } from "../../db/repositories/runs.ts";
import { normalizeCodexEvent } from "../../providers/codex/events.ts";
import { newRunLogCursor, readRunEntries } from "./appRunEntries.ts";
import { mergeRunEntries } from "../../app/runTimeline.ts";
import { EventBus } from "../../events/bus.ts";
import { createRouter } from "../router.ts";
import { registerAppRoutes } from "./appApi.ts";
import { rememberAppRun } from "../../app/appRunAccess.ts";
import { checkAppContract } from "../../app/appContract.ts";

type StreamReader = Pick<ReadableStreamDefaultReader<Uint8Array>, "read" | "cancel">;

test("Codex live entries survive first read, updates and reconnect without process logs and become a summary", async () => {
  const f = await runtimeFixture("normal");
  const run = createIssueRun(f.db, f.issueId);
  const sink = providerEventSink({ database: f.db, issueId: f.issueId, projectId: "demo", cwd: "/tmp/project", prompt: "input" }, run.id, 1);
  const emit = (method: string, extra: Record<string, unknown>) => sink.push(normalizeCodexEvent({ method,
    params: { threadId: "s", turnId: "t", ...extra } }));
  const cursor = newRunLogCursor();
  const read = (c = cursor) => mergeRunEntries(readRunEntries(f.db, getRun(f.db, `xw:run:issue_runs:${run.id}`)!, c));
  const flush = async () => { await sink.flush(); f.db.sqlite.run("delete from issue_events where type='issue.log'"); };
  emit("turn/started", { turn: { id: "t" } });
  emit("item/started", { item: { id: "cmd", type: "commandExecution", command: "bun test" } });
  await flush();
  expect(read()).toContainEqual(expect.objectContaining({ id: "cmd", kind: "command", state: "running" }));
  emit("item/completed", { item: { id: "cmd", type: "commandExecution", command: "bun test", exitCode: 0, aggregatedOutput: "passed" } });
  emit("item/completed", { item: { id: "file", type: "fileChange", changes: [{ path: "a.ts", diff: "+new" }] } });
  emit("item/completed", { item: { id: "msg", type: "agentMessage", text: "working" } });
  await flush();
  expect(read()).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "cmd", kind: "command", state: "completed", detail: "passed" }),
    expect.objectContaining({ kind: "file", text: "a.ts" }),
    expect.objectContaining({ id: "msg", kind: "agent", text: "working" })
  ]));
  expect(read(newRunLogCursor())).toEqual(read());
  emit("turn/completed", { turn: { id: "t", status: "interrupted" } });
  await flush();
  expect(read()).toHaveLength(1);
  expect(read()[0]?.id).toBe("agent-turn:codex:s:t");
  expect(read(newRunLogCursor())).toEqual(read());
  emit("item/completed", { item: { id: "msg", type: "agentMessage", text: "replayed" } });
  await flush();
  expect(read()).toHaveLength(1);
  expect(read()[0]?.id).toBe("agent-turn:codex:s:t");
});

test("live Codex entries without item IDs remain distinct across reconnects", async () => {
  const f = await runtimeFixture("normal"), run = createIssueRun(f.db, f.issueId);
  const sink = providerEventSink({ database: f.db, issueId: f.issueId, projectId: "demo", cwd: "/tmp/project", prompt: "input" }, run.id, 1);
  for (const text of ["first", "second"]) sink.push(normalizeCodexEvent({ method: "item/completed",
    params: { threadId: "missing-id", turnId: "t", item: { type: "agentMessage", text } } }));
  await sink.flush();
  const detail = getRun(f.db, `xw:run:issue_runs:${run.id}`)!;
  const entries = readRunEntries(f.db, detail, newRunLogCursor());
  expect(entries.map(entry => entry.text)).toEqual(["first", "second"]);
  expect(new Set(entries.map(entry => entry.id)).size).toBe(2);
  expect(readRunEntries(f.db, detail, newRunLogCursor())).toEqual(entries);
});

test("mobile SSE updates and reconnects from Codex memory then removes process entries on completion", async () => {
  const f = await runtimeFixture("normal");
  const run = createIssueRun(f.db, f.issueId), id = `xw:run:issue_runs:${run.id}`;
  const bus = new EventBus();
  const sink = providerEventSink({ database: f.db, bus, issueId: f.issueId, projectId: "demo", cwd: "/tmp/project", prompt: "input" }, run.id, 1);
  const emit = (method: string, extra: Record<string, unknown>) => sink.push(normalizeCodexEvent({ method,
    params: { threadId: "sse", turnId: "live", ...extra } }));
  emit("turn/started", { turn: { id: "live" } });
  emit("item/started", { item: { id: "cmd", type: "commandExecution", command: "bun test" } });
  await sink.flush();
  rememberAppRun(f.db, id);
  const router = createRouter();
  registerAppRoutes(router, { database: f.db, bus });
  const abort = new AbortController();
  const readers: StreamReader[] = [];
  const timeout = setTimeout(() => abort.abort(), 8000);
  const connect = async () => {
    const response = await router.handle(new Request(`http://localhost/api/app/runs/${encodeURIComponent(id)}/events`, { signal: abort.signal }));
    expect(response.status).toBe(200);
    const reader = response.body!.getReader(); readers.push(reader); return reader;
  };
  const until = async (reader: StreamReader, text: string) => {
    let received = "";
    while (!received.includes(text)) {
      const frame = await reader.read();
      if (frame.done) throw new Error(`SSE ended before ${text}: ${received}`);
      received += new TextDecoder().decode(frame.value);
    }
    for (const line of received.split("\n").filter(line => line.startsWith("data: "))) {
      expect(checkAppContract("app.run_event.v1", JSON.parse(line.slice(6)))).toEqual([]);
    }
    return received;
  };
  try {
    const reader = await connect();
    expect(await until(reader, '"run.state"')).toContain('"state":"running"');
    emit("item/completed", { item: { id: "cmd", type: "commandExecution", command: "bun test", exitCode: 0, aggregatedOutput: "sse-passed" } });
    emit("item/completed", { item: { id: "msg", type: "agentMessage", text: "sse-reply" } });
    await sink.flush();
    expect(await until(reader, "sse-reply")).toContain("sse-passed");
    expect(f.db.sqlite.query("select count(*) as count from issue_events where type='issue.log'").get()).toEqual({ count: 0 });
    const reconnect = await connect();
    expect(await until(reconnect, '"run.state"')).toContain("sse-reply");
    emit("turn/completed", { turn: { id: "live", status: "interrupted" } });
    await sink.flush();
    expect(await until(reader, '"entry_ids":["agent-turn:codex:sse:live"]')).toContain("sse-reply");
  } finally {
    clearTimeout(timeout); abort.abort();
    await Promise.all(readers.map(reader => reader.cancel()));
  }
});
