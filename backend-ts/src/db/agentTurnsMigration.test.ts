import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { runMigrations } from "./migrations.ts";
import { migrations } from "./schema/index.ts";

const databases: Database[] = [];
function legacyDatabase(): Database {
  const db = new Database(":memory:");
  databases.push(db);
  runMigrations(db, migrations.filter(m => m.id < "129"));
  return db;
}
function migrate(db: Database): void {
  expect(migrations.some(m => m.id === "129_agent_turns")).toBe(true);
  runMigrations(db, migrations.filter(m => m.id <= "129_agent_turns"));
}
function session(db: Database, provider = "codex", id = "session"): string {
  const key = `${provider}:${id}`;
  db.run(`insert into external_agent_sessions(id,agent,session_id,device_id,cwd,branch,updated_at)
    values(?,?,?,'device','/repo','topic','now')`, [key, provider, id]);
  return key;
}
function turn(db: Database, seq: number, turnId: string, key = "codex:session", finished = "2026-11-15T00:00:02.250Z"): void {
  db.run(`insert into external_agent_turns values(?,?,?,?,?,?,?)`,
    [key, seq, turnId, `prompt ${seq}`, `reply ${seq}`, "2026-11-15T00:00:00.000Z", finished]);
}
afterEach(() => { for (const db of databases.splice(0)) db.close(); });

test("agent turns migration bootstraps an empty database with required indexes", () => {
  const db = new Database(":memory:");
  databases.push(db);
  migrate(db);
  expect(db.query("select * from agent_turns").all()).toEqual([]);
  expect(db.query("pragma index_info(idx_agent_turns_run)").all()).toMatchObject([{ name: "run_id" }]);
  expect(db.query("pragma index_info(idx_agent_turns_session)").all()).toMatchObject([
    { name: "provider" }, { name: "session_id" }
  ]);
});

test("agent turns migration preserves summaries, session metadata and all providers", () => {
  const db = legacyDatabase();
  turn(db, 1, "native", session(db));
  turn(db, 1, "other", session(db, "claude"));
  const before = db.query("select * from external_agent_turns order by session_key,seq").all();
  migrate(db);
  expect(db.query("select * from agent_turns where provider='codex'").get()).toEqual({
    id: "codex:session:native", origin: "desktop_hook", run_id: null, attempt_id: null, issue_id: null,
    provider: "codex", session_id: "session", turn_id: "native", node_id: "", cwd: "/repo", branch: "topic",
    status: "completed", started_at: "2026-11-15T00:00:00.000Z", ended_at: "2026-11-15T00:00:02.250Z",
    duration_ms: 2250, user_text: "prompt 1", final_message: "reply 1", commands_json: "[]",
    files_changed_json: "[]", usage_json: "{}", error: ""
  });
  expect(db.query("select count(*) n from agent_turns").get()).toEqual({ n: before.length });
  expect(db.query("select * from external_agent_turns order by session_key,seq").all()).toEqual(before);
});

test("agent turns migration uses seq for missing IDs and retains incomplete and orphan turns", () => {
  const db = legacyDatabase();
  turn(db, 9, "", session(db), "");
  turn(db, 2, "", "codex:orphan");
  migrate(db);
  expect(db.query("select id,turn_id,status,duration_ms from agent_turns where session_id='session'").get())
    .toEqual({ id: "codex:session:9", turn_id: "", status: "running", duration_ms: null });
  expect(db.query("select id,cwd from agent_turns where session_id='orphan'").get())
    .toEqual({ id: "codex:orphan:2", cwd: "" });
});

test("agent turns migration preserves duplicate IDs and avoids native and generated ID collisions deterministically", () => {
  const snapshots = [];
  for (const reverse of [false, true]) {
    const db = legacyDatabase();
    session(db);
    const ids = ["native", "native", "native:seq:2", "native:seq:2:seq:2", "", "5"];
    const rows = ids.map((id, i) => ({ id, seq: i + 1 }));
    for (const row of reverse ? rows.reverse() : rows) turn(db, row.seq, row.id);
    migrate(db);
    const result = db.query<{ id: string; turn_id: string; user_text: string }, []>(
      "select id,turn_id,user_text from agent_turns order by user_text"
    ).all();
    expect(result).toHaveLength(ids.length);
    expect(new Set(result.map(row => row.id)).size).toBe(ids.length);
    expect(result.map(row => row.turn_id)).toEqual(ids);
    snapshots.push(result);
    runMigrations(db, migrations.filter(m => m.id <= "129_agent_turns"));
    expect(db.query("select count(*) n from agent_turns").get()).toEqual({ n: ids.length });
  }
  expect(snapshots[0]).toEqual(snapshots[1]);
});

test("agent turns migration handles absent and invalid duration without inventing elapsed time", () => {
  const db = legacyDatabase();
  session(db);
  turn(db, 1, "one");
  turn(db, 2, "two");
  db.run("update external_agent_turns set prompted_at='' where seq=1");
  db.run("update external_agent_turns set prompted_at='invalid' where seq=2");
  migrate(db);
  expect(db.query("select duration_ms from agent_turns").all()).toEqual([{ duration_ms: null }, { duration_ms: null }]);
});
