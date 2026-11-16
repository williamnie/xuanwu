import { expect, test } from "bun:test";
import { createTestFixture } from "./runApi.testFixture.ts";
import { getRun } from "../../db/repositories/runs.ts";
import { upsertAgentTurn, type AgentTurn } from "../../db/repositories/agentTurns.ts";
import type { RunID } from "../../domain/run/contracts.ts";
import { transcriptResponse } from "./runApi.transcriptResponse.ts";
import { newRunLogCursor, readAppRun } from "../app/appRunApi.ts";
import { rememberAppRun } from "../../app/appRunAccess.ts";
import { checkAppContract } from "../../app/appContract.ts";

const fixture = createTestFixture();
async function setup(provider = "codex") {
  const db = await fixture.openFixtureDatabase();
  fixture.insertProject(db, "summary");
  const issue = fixture.insertIssue(db, "summary", "轮次摘要", "in_progress");
  const id = fixture.insertRun(db, issue, "in_progress", { provider, sessionID: "session", startedAt: fixture.timestamp(0) }) as RunID;
  const run = getRun(db, id)!;
  const attempt = run.attempts[0]!.id;
  const turn = (turnId: string, status: AgentTurn["status"] = "completed", overrides: Partial<AgentTurn> = {}) => {
    const row: AgentTurn = { id: `codex:session:${turnId}`, origin: "core_run", run_id: run.legacy.id,
      attempt_id: attempt, issue_id: issue, provider: "codex", session_id: "session", turn_id: turnId,
      node_id: "node-1", cwd: "/tmp", branch: "test", status, started_at: fixture.timestamp(1),
      ended_at: status === "running" ? "" : fixture.timestamp(3), duration_ms: 2000,
      user_text: `输入 ${turnId}`, final_message: `回复 ${turnId}`,
      commands_json: JSON.stringify([{ command: "bun test", exit_code: 0, duration_ms: 12, output_tail: "passed" }]),
      files_changed_json: JSON.stringify([{ path: "src/a.ts", additions: 2, deletions: 1 }]), usage_json: "{}", error: "", ...overrides };
    upsertAgentTurn(db, row);
    return row;
  };
  const log = (turnId: string, text: string, seconds = 2) => {
    db.sqlite.run("insert into issue_events(issue_id,type,payload,created_at) values(?,'issue.log',?,?)", [issue,
      JSON.stringify({ provider, raw_method: "item/completed", text,
        payload: { item_id: `log:${turnId}:${seconds}`, item_type: "agentMessage" },
        runtime_evidence_correlation: { run_id: id, attempt_id: attempt, provider_session_id: "session", provider_turn_id: turnId } }), fixture.timestamp(seconds)]);
  };
  const transcript = (query = "") => transcriptResponse({ database: db }, new Request(`http://local/api/runs/${encodeURIComponent(id)}/transcript?${query}`)) as { data: Array<Record<string, any>>; nextCursor: string };
  rememberAppRun(db, id);
  const cursor = newRunLogCursor();
  const app = () => readAppRun({ database: db }, id, () => ({}) as never, cursor);
  return { db, id, issue, turn, log, transcript, app };
}

test("completed Codex turns replace process logs with four-part summaries and unavailable native references", async () => {
  const f = await setup();
  f.turn("one"); f.turn("two", "failed", { ended_at: fixture.timestamp(4), error: "失败原因" });
  f.log("one", "old process"); f.log("two", "old final");
  const page = f.transcript();
  expect(page.data).toHaveLength(2);
  expect(page.data.map(x => x.turn_summary?.turn_id)).toEqual(["one", "two"]);
  expect(page.data[0]!.turn_summary).toMatchObject({ session_id: "session", node_id: "node-1", available: false });
  for (const text of ["你说的", "输入 one", "最后回复", "回复 one", "bun test", "src/a.ts", "+2", "−1"]) expect(page.data[0]!.text).toContain(text);
  expect(JSON.stringify(page)).not.toContain("old process");
});

test("running turns keep updating beside completed summaries and mobile cached process rows disappear on completion", async () => {
  const f = await setup();
  f.turn("done"); f.turn("live", "running");
  f.log("done", "old process"); f.log("live", "working", 5);
  expect(f.app().entries.map(x => x.text).join("\n")).toContain("working");
  f.log("live", "new update", 6);
  expect(f.app().entries.map(x => x.text).join("\n")).toContain("new update");
  f.turn("live", "interrupted", { ended_at: fixture.timestamp(7) });
  const app = f.app();
  expect(checkAppContract("app.run_timeline.v1", app)).toEqual([]);
  expect(app.entries).toHaveLength(2);
  expect(app.entries.map(x => x.text).join("\n")).not.toContain("working");
  expect(app.entries.map(x => x.text).join("\n")).not.toContain("old process");
  expect(f.transcript().data).toHaveLength(2);
});

for (const provider of ["codex", "claude"]) test(`${provider} legacy logs remain available without applicable summaries`, async () => {
  const f = await setup(provider);
  f.log("old", "legacy");
  f.turn("old", "completed", { origin: "desktop_hook" });
  expect(f.transcript().data.map(x => x.text)).toEqual(["legacy"]);
  expect(f.app().entries.map(x => x.text)).toEqual(["legacy"]);
  if (provider === "claude") {
    f.turn("old");
    expect(f.transcript().data.map(x => x.text)).toEqual(["legacy"]);
  }
});

test("summary pages retain all same-time turns and scope to the selected attempt", async () => {
  const f = await setup();
  f.turn("one"); f.turn("two"); f.turn("foreign", "completed", { attempt_id: "another-attempt" });
  const first = f.transcript("limit=1");
  expect(first.nextCursor).not.toBe("");
  const second = f.transcript(`limit=1&before_id=${encodeURIComponent(first.nextCursor)}`);
  expect([...first.data, ...second.data].map(x => x.turn_summary?.turn_id).sort()).toEqual(["one", "two"]);
  expect(second.nextCursor).toBe("");
});

test("Work timeline projects completed turn summaries without duplicate issue.log evidence", async () => {
  const { queryWorkTimeline } = await import("../../domain/work/timeline.ts");
  const f = await setup();
  f.turn("one"); f.log("one", "old process");
  const page = queryWorkTimeline(f.db, `xw:work:issues:${f.issue}`);
  const summaries = page.items.filter(x => x.source.authority === ("agent_turns" as string));
  expect(summaries).toHaveLength(1);
  expect(summaries[0]!.summary).toContain("输入 one");
  expect(summaries[0]!.payload.turn_summary).toMatchObject({ turn_id: "one", available: false });
  expect(page.items.some(x => x.summary.includes("old process"))).toBe(false);
});

test("empty summaries remain authoritative and unrelated sessions cannot hide legacy logs", async () => {
  const f = await setup();
  f.turn("empty", "completed", { user_text: "", final_message: "", commands_json: "[]", files_changed_json: "[]" });
  f.log("empty", "do not resurrect");
  f.turn("shared", "completed", { session_id: "other-session" });
  f.log("shared", "different session");
  const page = f.transcript();
  expect(page.data.filter(x => x.turn_summary)).toHaveLength(2);
  expect(JSON.stringify(page)).not.toContain("do not resurrect");
  expect(JSON.stringify(page)).toContain("different session");
});

test("mobile SSE sends current entry identities when a live turn becomes a summary", async () => {
  const { EventBus } = await import("../../events/bus.ts");
  const { createRouter } = await import("../router.ts");
  const { createAppFeedUpdates } = await import("../../app/appFeedUpdates.ts");
  const { registerAppRunRoutes } = await import("../app/appRunApi.ts");
  const f = await setup();
  f.turn("live", "running"); f.log("live", "live step");
  const bus = new EventBus();
  const updates = createAppFeedUpdates(bus, () => ({}) as never);
  const router = createRouter();
  registerAppRunRoutes(router, { database: f.db, bus }, updates);
  const abort = new AbortController();
  const response = await router.handle(new Request(`http://local/api/app/runs/${encodeURIComponent(f.id)}/events`, { signal: abort.signal }));
  const reader = response.body!.getReader();
  const until = async (needle: string) => {
    let text = "";
    while (!text.includes(needle)) {
      const next = await reader.read();
      if (next.done) throw new Error("SSE closed before update");
      text += new TextDecoder().decode(next.value);
    }
    return text;
  };
  try {
    expect(await until('"type":"run.state"')).toContain("log:live:2");
    f.turn("live"); bus.publish({ type: "app.feed_changed" });
    const text = await until('"type":"run.state"');
    const frames = text.split("\n").filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6)));
    frames.forEach(frame => expect(checkAppContract("app.run_event.v1", frame)).toEqual([]));
    expect(frames.find(frame => frame.type === "run.state").entry_ids).toEqual(["agent-turn:codex:session:live"]);
    expect(frames.find(frame => frame.type === "run.upsert").entry.turn_summary.turn_id).toBe("live");
  } finally { abort.abort(); await reader.cancel(); }
});
