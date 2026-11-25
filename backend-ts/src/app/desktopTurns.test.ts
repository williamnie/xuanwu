import { expect, test } from "bun:test";
import { useTestDatabase } from "../testing/harness.ts";
import { recordAgentSessionReport, readAgentSession, unseenAgentSessionCards } from "./externalAgentSessions.ts";
import { applyContinuationUpdate } from "./sessionContinuationStore.ts";

const database = useTestDatabase("desktop-turns-");
const now = new Date("2026-11-16T01:00:00Z");
const at = "2026-11-16T00:00:00.000Z";
const end = "2026-11-16T00:01:00.000Z";
function report(db: Awaited<ReturnType<typeof database>>, agent: "codex" | "claude", event: "prompt" | "stop", text: string) {
  recordAgentSessionReport(db, "session-hook:local:test", { agent, session_id: "session", event, text,
    turn_id: event === "stop" ? "native" : undefined, at: event === "stop" ? end : at, cwd: "/repo", branch: "topic" }, now);
}

test("Codex hooks write only desktop agent turns and preserve cards, ordering and deduplication", async () => {
  const db = await database();
  report(db, "codex", "prompt", "检查实现");
  report(db, "codex", "stop", "是否继续？");
  report(db, "codex", "stop", "是否继续？");
  expect(db.sqlite.query("select origin,provider,turn_id,user_text,final_message,status,duration_ms from agent_turns").all())
    .toEqual([{ origin: "desktop_hook", provider: "codex", turn_id: "native", user_text: "检查实现", final_message: "是否继续？", status: "completed", duration_ms: 60000 }]);
  expect(db.sqlite.query("select count(*) n from external_agent_turns").get()).toEqual({ n: 0 });
  expect(readAgentSession(db, "codex:session")?.turns).toEqual([{ seq: 1, user: "检查实现", assistant: "是否继续？", at: end }]);
  expect(unseenAgentSessionCards(db, now)[0]?.card).toMatchObject({ kind: "decide", label: "codex · 在问你", headline: "检查实现" });
});

test("Claude hooks continue to use the old table and display the same turn", async () => {
  const db = await database();
  report(db, "claude", "prompt", "检查实现");
  report(db, "claude", "stop", "完成");
  expect(db.sqlite.query("select count(*) n from agent_turns").get()).toEqual({ n: 0 });
  expect(db.sqlite.query("select user_text,assistant_text from external_agent_turns").get()).toEqual({ user_text: "检查实现", assistant_text: "完成" });
  expect(readAgentSession(db, "claude:session")?.turns).toEqual([{ seq: 1, user: "检查实现", assistant: "完成", at: end }]);
});

test("Codex continuation and native hooks bind a single new-table turn", async () => {
  const db = await database();
  recordAgentSessionReport(db, "session-hook:local:test", { agent: "codex", session_id: "session", event: "end", at }, now);
  db.sqlite.run(`insert into external_agent_messages(id,session_key,client_message_id,device_id,cwd,text,created_at,updated_at)
    values('message','codex:session','client','session-hook:local:test','/repo','检查实现',?,?)`, [at, at]);
  applyContinuationUpdate(db, { message_id: "message", status: "running", turn_id: "native" }, new Date(at));
  report(db, "codex", "prompt", "检查实现");
  report(db, "codex", "stop", "完成");
  applyContinuationUpdate(db, { message_id: "message", status: "completed", turn_id: "native" }, new Date(end));
  expect(db.sqlite.query("select count(*) n from agent_turns where origin='desktop_hook'").get()).toEqual({ n: 1 });
  expect(db.sqlite.query("select count(*) n from external_agent_turns").get()).toEqual({ n: 0 });
  expect(readAgentSession(db, "codex:session")?.turns).toEqual([{ seq: 1, message_id: "message", user: "检查实现", assistant: "完成", at: end }]);
});

test("Codex detail ignores old-table changes and core runs; retention never deletes core runs", async () => {
  const db = await database();
  report(db, "codex", "prompt", "检查实现");
  report(db, "codex", "stop", "完成");
  db.sqlite.run(`insert into external_agent_turns(session_key,seq,user_text) values('codex:session',90,'stale')`);
  db.sqlite.run(`insert into agent_turns(id,origin,provider,session_id,turn_id,status,final_message)
    values('core','core_run','codex','session','core','completed','private')`);
  expect(readAgentSession(db, "codex:session")?.turns).toHaveLength(1);
  for (let i = 0; i < 22; i++) recordAgentSessionReport(db, "session-hook:local:test", {
    agent: "codex", session_id: "session", event: "stop", text: `reply ${i}`, at: new Date(Date.parse(end) + i + 1).toISOString()
  }, now);
  expect(readAgentSession(db, "codex:session")?.turns).toHaveLength(20);
  expect(db.sqlite.query("select count(*) n from agent_turns where origin='core_run'").get()).toEqual({ n: 1 });
  recordAgentSessionReport(db, "session-hook:local:test", { agent: "codex", session_id: "new", event: "end", at: "2026-12-01T00:00:00Z" }, new Date("2026-12-01T00:00:00Z"));
  expect(db.sqlite.query("select count(*) n from agent_turns where origin='desktop_hook'").get()).toEqual({ n: 0 });
  expect(db.sqlite.query("select count(*) n from agent_turns where origin='core_run'").get()).toEqual({ n: 1 });
});

test("native ID collisions preserve distinct desktop turns and a core record with the same ID", async () => {
  const db = await database();
  db.sqlite.run(`insert into agent_turns(id,origin,provider,session_id,turn_id,status,final_message)
    values('codex:session:native','core_run','codex','session','native','completed','core reply')`);
  report(db, "codex", "prompt", "检查实现");
  report(db, "codex", "stop", "完成");
  recordAgentSessionReport(db, "session-hook:local:test", { agent: "codex", session_id: "session", event: "stop", turn_id: "native", text: "another", at: "2026-11-16T00:02:00Z" }, now);
  expect(db.sqlite.query("select final_message from agent_turns where origin='core_run'").get()).toEqual({ final_message: "core reply" });
  expect(readAgentSession(db, "codex:session")?.turns.map(turn => [turn.seq, turn.assistant])).toEqual([[1, "完成"], [2, "another"]]);
  expect(db.sqlite.query("select count(*) n from external_agent_turns").get()).toEqual({ n: 0 });
});

test("background calls and Xuanwu executor sessions do not become session cards", async () => {
  const json = await database();
  report(json, "codex", "prompt", "You are an expert at upholding safety standards");
  report(json, "codex", "stop", "{\"exclude\": []}");
  expect(unseenAgentSessionCards(json, now)).toHaveLength(0);

  const managed = await database();
  report(managed, "codex", "prompt", "1155｜修复");
  report(managed, "codex", "stop", "已补齐埋点。\nRUNNER_OUTCOME: completed");
  expect(unseenAgentSessionCards(managed, now)).toHaveLength(1);
  managed.sqlite.run("insert into agent_sessions(session_key,provider,provider_session_id,issue_id,created_at,updated_at) values('codex:session','codex','session',1155,?,?)", [at, at]);
  expect(unseenAgentSessionCards(managed, now)).toHaveLength(0);
});
