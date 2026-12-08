import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openDatabase } from "../../db/database.ts";
import { createPiAction } from "../../db/repositories/pi.ts";
import { executeSafePiAction } from "../../pi/actions/actionEngine.ts";
import { runCli } from "../../cli/command.ts";
import { PruneError, pruneEvents } from "./prune.ts";
const roots: string[] = [];
const NOW = "2026-11-07T00:00:00Z", OLD = "2026-01-01T00:00:00Z", RECENT = "2026-11-06T00:00:00Z";
const BIG = JSON.stringify({ text: "你".repeat(1500) });
afterEach(() => { while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "events-prune-")); roots.push(root);
  const dbPath = join(root, "runner.db"), db = new Database(dbPath);
  // Minimal SQLite fixtures follow the existing maintenance.test.ts approach.
  db.run(`create table issues(id integer primary key, status text);
    create table issue_events(id integer primary key, issue_id integer, type text, payload text, created_at text);
    create table event_summary_projection_compact(source_event_id integer primary key, payload_ref integer,
      issue_id integer default 1, project_ref integer default 1, run_ref integer default 1,
      event_type_ref integer default 1, source_payload_bytes integer default 0,
      source_sha256 blob default x'', event_created_at text default '');
    create index idx_event_summary_projection_compact_payload on event_summary_projection_compact(payload_ref);
    create table event_summary_projection_compat_modes(source_event_id integer primary key);
    create table event_summary_projection(source text, source_event_id integer);
    create table event_summary_projection_payloads(payload_ref integer primary key, summary_payload blob);
    create table pi_actions(id text primary key, action_type text, result_json text, updated_at text, payload_json text default '{}', status text default 'pending', idempotency_key text default '');
    create table pi_action_events(id integer primary key, action_id text, conversation_id text, event_type text,
      payload_json text default '{}', result_json text default '{}', created_at text);
    create table pi_guardian_event_inbox(sequence_id integer primary key, status text, consumed_at text, normalized_payload_json text);
    insert into issues values(1,'done'),(2,'in_progress'),(3,'cancelled'),(4,'failed');`);
  return { root, dbPath, db };
}
function log(db: Database, id: number, method?: string | null, options: {
  issue?: number; date?: string; type?: string; extra?: Record<string, unknown>;
} = {}) {
  db.run("insert into issue_events values(?,?,?,?,?)", [id, options.issue ?? 1, options.type ?? "issue.log",
    JSON.stringify({ raw_method: method, ...options.extra }), options.date ?? OLD]);
}
function event(db: Database, id: number, type: string, date = OLD, conversation = "c", action = "read", result = BIG) {
  db.run("insert into pi_action_events values(?,?,?,?,?,?,?)", [id, action, conversation, type, "{}", result, date]);
}
function artifact(root: string, hash = "a".repeat(64)) {
  const ref = `artifacts/issue-logs/${hash.slice(0, 2)}/${hash}.json.gz`, file = join(root, ref);
  mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, "fixture");
  return { file, marker: { schema_version: "issue-log-payload-artifact.v1", encoding: "gzip+json", ref,
    sha256: hash, bytes: 100, stored_bytes: 7 } };
}
function snapshot(db: Database) {
  return db.query<{ name: string }, []>("select name from sqlite_master where type='table' order by name").all()
    .map(({ name }) => [name, db.query(`select * from ${name} order by 1`).all()]);
}
function populate(db: Database) {
  log(db, 1, "item/started"); log(db, 2, "item/commandExecution/outputDelta");
  log(db, 3, "item/completed", { extra: { payload: { item_type: "agentMessage" } } }); log(db, 4, "turn/completed"); log(db, 5, null);
  log(db, 6, "item/started", { date: RECENT }); log(db, 7, "item/started", { issue: 2 });
  db.run("insert into event_summary_projection_compact(source_event_id,payload_ref) values(1,1),(2,2),(3,2)");
  db.run("insert into event_summary_projection_compat_modes values(1),(2),(3)");
  db.run("insert into event_summary_projection values('issue_events',1),('other',1)");
  db.run("insert into event_summary_projection_payloads values(1,x'6162'),(2,x'63')");
  for (const [id, type, result, date] of [["read", "session.list", BIG, OLD], ["write", "issue.create", BIG, OLD],
    ["small", "session.list", "{}", OLD], ["recent", "session.list", BIG, RECENT]]) {
    db.run("insert into pi_actions(id,action_type,result_json,updated_at) values(?,?,?,?)", [id!, type!, result!, date!]);
  }
  event(db, 1, "execution_result"); event(db, 2, "execution_result", OLD, "c", "write");
  event(db, 3, "execution_result", RECENT); event(db, 4, "execution_result", OLD, "c", "small", "{}");
  event(db, 5, "runtime_tool_registry_snapshot"); event(db, 6, "runtime_resource_snapshot");
  event(db, 7, "runtime_context_projected"); event(db, 8, "runtime_context_projected", RECENT);
  event(db, 9, "runtime_context_budget_observed"); event(db, 10, "runtime_context_budget_observed");
  event(db, 11, "runtime_context_budget_observed", OLD, "other"); event(db, 12, "other");
  db.run(`insert into pi_guardian_event_inbox values(1,'consumed',?,'{"x":1}'),
    (2,'pending',?,'{"x":1}'),(3,'consumed',?,'{"x":1}'),(4,'consumed','','{"x":1}')`, [OLD, OLD, RECENT]);
}
test("dry-run reports matches/bytes and leaves all database content and file bytes unchanged", async () => {
  const { root, dbPath, db } = fixture();
  try {
    populate(db); const a = artifact(root); log(db, 8, "item/completed", { extra: { issue_log_artifact: a.marker, payload: { item_type: "commandExecution" } } });
    const before = snapshot(db), bytes = readFileSync(dbPath);
    const report = await pruneEvents({ dbPath, now: NOW, batchSize: 1 });
    expect(report.dry_run).toBe(true);
    expect(report.rules.map((r) => r.matched_rows)).toEqual([4, 1, 1, 3, 1, 3, 1, 1, 0, 0, 0, 1, 0]);
    expect(report.rules[0]!.bytes).toBe(db.query<{ bytes: number }, []>(
      "select sum(length(cast(payload as blob))) bytes from issue_events where id in (1,2,5,8)").get()!.bytes);
    expect(report.rules[1]!.bytes).toBe(Buffer.byteLength(BIG));
    expect(report.rules.every((r) => r.modified_rows === 0)).toBe(true);
    expect(snapshot(db)).toEqual(before); expect(readFileSync(dbPath)).toEqual(bytes); expect(existsSync(a.file)).toBe(true);
  } finally { db.close(); }
});
test("apply cleans eligible data, projections and files, preserving protected data; second apply changes nothing", async () => {
  const { root, dbPath, db } = fixture();
  try {
    populate(db); const a = artifact(root); log(db, 8, "item/completed", { extra: { issue_log_artifact: a.marker, payload: { item_type: "commandExecution" } } });
    const report = await pruneEvents({ dbPath, now: NOW, apply: true, batchSize: 1 });
    expect(report.rules.map((r) => r.modified_rows)).toEqual([4, 1, 1, 3, 1, 3, 1, 1, 0, 0, 0, 1, 0]);
    expect(db.query("select id from issue_events order by id").all()).toEqual([3,4,6,7].map((id) => ({ id })));
    expect(db.query("select source_event_id,payload_ref from event_summary_projection_compact").all()).toEqual([{ source_event_id: 3, payload_ref: 2 }]);
    expect(db.query("select * from event_summary_projection_compat_modes").all()).toEqual([{ source_event_id: 3 }]);
    expect(db.query("select * from event_summary_projection").all()).toEqual([{ source: "other", source_event_id: 1 }]);
    expect(db.query("select payload_ref from event_summary_projection_payloads").all()).toEqual([{ payload_ref: 2 }]);
    expect(existsSync(a.file)).toBe(false); expect(report.artifacts.deleted).toBe(1);
    const omitted = JSON.parse(db.query<{ result_json: string }, []>("select result_json from pi_actions where id='read'").get()!.result_json);
    expect(omitted).toEqual({ omitted: "retention", bytes: Buffer.byteLength(BIG), note: "只读结果已超过保留期，需要时请重新查询" });
    expect(db.query("select id from pi_action_events where id in (1,2,4)").all()).toEqual([]);
    expect(db.query("select result_json from pi_actions where id<>'read' order by id").all())
      .toEqual([{ result_json: BIG }, { result_json: "{}" }, { result_json: BIG }]);
    expect(db.query("select id from pi_action_events order by id").all()).toEqual([3,8,10,11,12].map((id) => ({ id })));
    expect(db.query("select normalized_payload_json from pi_guardian_event_inbox order by sequence_id").all())
      .toEqual(['{"x":1}', '{"x":1}', '{"x":1}'].map((normalized_payload_json) => ({ normalized_payload_json })));
    const second = await pruneEvents({ dbPath, now: NOW, apply: true });
    expect(second.rules.every((r) => r.modified_rows === 0)).toBe(true);
  } finally { db.close(); }
});
test("R1 keeps only transcript replies and terminal skeleton while protecting recent and active issues", async () => {
  const { dbPath, db } = fixture();
  try {
    log(db, 1, "item/completed", { extra: { payload: { item_type: "agentMessage" } } });
    ["turn/completed", "error", "protocol/error", "result.success", "result.error_max_turns"]
      .forEach((method, i) => log(db, i+2, method));
    log(db, 7, null, { extra: { type: "done" } }); log(db, 8, "unknown", { extra: { type: "error" } });
    log(db, 9, "item/completed", { extra: { payload: { item_type: "commandExecution" } } });
    log(db, 10, "item/completed", { extra: { payload: { item_type: "fileChange" } } });
    log(db, 11, null); log(db, 12); log(db, 13, ""); log(db, 14, "turn/started");
    log(db, 15, "unknown"); log(db, 16, "resultXsuccess");
    log(db, 17, "item/completed", { extra: { item_type: "agentMessage" } });
    log(db, 18, null, { date: RECENT }); log(db, 19, null, { issue: 2 });
    log(db, 25, null, { type: "handoff.delivery_completed.v1" });
    log(db, 20, null, { type: "issue.other" }); log(db, 21, null, { date: "2026-10-08T00:00:00Z" });
    log(db, 22, null, { issue: 3 }); log(db, 23, null, { issue: 4 });
    db.run("insert into issue_events values(24,1,'issue.log','invalid',?)", [OLD]);
    const report = await pruneEvents({ dbPath, now: NOW, apply: true });
    expect(report.rules[0]).toMatchObject({ rule: "issue_log_history", modified_rows: 12 });
    expect(db.query("select id from issue_events order by id").all())
      .toEqual([1,2,3,4,5,6,7,8,18,19,21,25].map((id) => ({ id })));
  } finally { db.close(); }
});
test("R5 deletes seven old audit types, preserves functional events and recent rows, and is idempotent", async () => {
  const { dbPath, db } = fixture();
  try {
    const deleted = ["tool_call_audit", "candidate", "gate_decision", "execution_started", "execution_result", "execution_error", "pending_approval"];
    const retained = ["compatibility.legacy_used.v1", "runtime_context_budget_observed", "inbox.autonomy_auto_executed",
      "inbox.draft_superseded_by_self_reply", "inbox.items_closed", "inbox.items_reopened", "im_context_policy_observed",
      "optional_skill.called", "connector.tested", "compatibility.automation_legacy_used.v1"];
    deleted.forEach((type, i) => { event(db, i+1, type); event(db, i+101, type, RECENT); });
    retained.forEach((type, i) => event(db, i+201, type));
    const dry = await pruneEvents({ dbPath, now: NOW });
    expect(dry.rules.find((r) => r.rule === "pi_audit_history")).toMatchObject({ matched_rows: 7, bytes: 7*(2+Buffer.byteLength(BIG)), modified_rows: 0 });
    const report = await pruneEvents({ dbPath, now: NOW, apply: true, batchSize: 2 });
    expect(report.rules.find((r) => r.rule === "pi_audit_history")!.modified_rows).toBe(7);
    expect(db.query("select id from pi_action_events order by id").all())
      .toEqual([...deleted.map((_, i) => i+101), ...retained.map((_, i) => i+201)].map((id) => ({ id })));
    const again = await pruneEvents({ dbPath, now: NOW, apply: true });
    expect(again.rules.every((r) => r.modified_rows === 0)).toBe(true);
  } finally { db.close(); }
});
test("artifact cleanup skips unsafe/symlink paths, missing files and retained shared references", async () => {
  const { root, dbPath, db } = fixture();
  try {
    const shared = artifact(root); log(db, 1, "item/started", { extra: { issue_log_artifact: shared.marker } });
    log(db, 2, "item/completed", { extra: { issue_log_artifact: shared.marker, payload: { item_type: "agentMessage" } } });
    log(db, 3, "item/started", { extra: { issue_log_artifact: { ...shared.marker, ref: "../outside" } } });
    const linked = artifact(root, "b".repeat(64)), outside = join(root, "outside");
    writeFileSync(outside, "safe"); rmSync(linked.file); symlinkSync(outside, linked.file);
    log(db, 4, "item/started", { extra: { issue_log_artifact: linked.marker } });
    const missing = artifact(root, "c".repeat(64)); rmSync(missing.file);
    log(db, 5, "item/started", { extra: { issue_log_artifact: missing.marker } });
    const report = await pruneEvents({ dbPath, now: NOW, apply: true });
    expect(report.artifacts).toEqual({ deleted: 0, missing: 1, skipped: 3 });
    expect(readFileSync(outside, "utf8")).toBe("safe"); expect(existsSync(shared.file)).toBe(true);
  } finally { db.close(); }
});
test("expired completed read action can be queried again through the public action engine", async () => {
  const root = mkdtempSync(join(tmpdir(), "prune-replay-")); roots.push(root);
  const database = await openDatabase({ stateDir: root });
  try {
    const action = createPiAction(database, { id: "replay-read", idempotency_key: "prune-replay", action_type: "session.list",
      status: "completed", result_json: BIG, created_at: OLD, updated_at: OLD });
    database.sqlite.run("update pi_actions set created_at=?, updated_at=? where id=?", [OLD, OLD, action.id]);
    await pruneEvents({ dbPath: database.path, now: NOW, apply: true });
    expect(database.sqlite.query("select id from pi_actions where id = ?").get(action.id)).toBeNull();
    let executed = false;
    await executeSafePiAction(database, {}, { actionType: "session.list", idempotencyKey: "prune-replay",
      payload: {}, execute: () => { executed = true; return { refreshed: true }; } });
    expect(executed).toBe(true);
  } finally { database.close(); }
});
test("CLI parses retention flags and emits JSON or readable per-rule statistics", async () => {
  const { dbPath, db } = fixture(); db.close();
  for (const json of [false, true]) {
    let output = "", error = "";
    const code = await runCli(["maintenance", "events", "prune", "--db", dbPath, "--now", NOW,
      "--days", "30", "--debug-days", "14", "--guardian-days", "7", "--batch-size", "2", ...(json ? ["--json"] : [])],
      { write: (text) => { output += text; } }, { write: (text) => { error += text; } });
    expect(error).toBe(""); expect(code).toBe(0);
    if (json) expect(JSON.parse(output)).toMatchObject({ operation: "events_prune", dry_run: true });
    else { expect(output).toContain("matched_rows=0 bytes=0 modified_rows=0"); expect(output).toContain("需要先停 Core"); }
  }
});

test("busy batches retry, then report partial progress without swallowing persistent lock errors", async () => {
  const { dbPath, db } = fixture();
  try {
    log(db, 1, "item/started"); db.run("begin immediate");
    const release = setTimeout(() => db.run("commit"), 300);
    try {
      const report = await pruneEvents({ dbPath, now: NOW, apply: true });
      expect(report.rules[0]!.modified_rows).toBe(1);
    } finally { clearTimeout(release); }
    log(db, 2, "item/started"); db.run("begin immediate");
    try {
      await pruneEvents({ dbPath, now: NOW, apply: true });
      throw new Error("expected persistent lock failure");
    } catch (error) {
      expect(error).toBeInstanceOf(PruneError);
      expect((error as PruneError).report.rules[0]!.modified_rows).toBe(0);
      expect(String(error)).toContain("partial report=");
    } finally { db.run("rollback"); }
  } finally { db.close(); }
});
test("batch failure preserves committed progress and returns its partial report", async () => {
  const { dbPath, db } = fixture();
  try {
    log(db, 1, "item/started"); log(db, 2, "item/started");
    db.run("create trigger reject_second before delete on issue_events when old.id=2 begin select raise(abort,'fixture failure'); end");
    try {
      await pruneEvents({ dbPath, now: NOW, apply: true, batchSize: 1 });
      throw new Error("expected failure");
    } catch (error) {
      expect(error).toBeInstanceOf(PruneError);
      expect((error as PruneError).report.rules[0]!.modified_rows).toBe(1);
      expect(db.query("select id from issue_events").all()).toEqual([{ id: 2 }]);
    }
  } finally { db.close(); }
});

test("unmigrated databases fail with an upgrade hint and no mutations", async () => {
  const { dbPath, db } = fixture();
  try {
    db.run("drop index idx_event_summary_projection_compact_payload");
    const before = readFileSync(dbPath);
    for (const apply of [false, true]) {
      await expect(pruneEvents({ dbPath, now: NOW, apply })).rejects.toThrow("请先用新版本启动一次 Core 完成迁移");
      expect(readFileSync(dbPath)).toEqual(before);
    }
  } finally { db.close(); }
});

test("tracker TTL and action history apply the same eligibility as dry-run", async () => {
  const { dbPath, db } = fixture();
  try {
    db.run(`create table tracker_sync_events(id integer primary key, detail_json text, created_at text);
      insert into tracker_sync_events values (1, '{}', '${OLD}'), (2, '{}', '${RECENT}');
      insert into pi_actions(id,action_type,result_json,updated_at,status,idempotency_key) values
        ('read','session.list','{}','${OLD}','completed','read-key'),
        ('write','issue.create','{}','${OLD}','completed',''),
        ('protected','issue.create','{}','${OLD}','completed','write-key'),
        ('pending','session.list','{}','${OLD}','pending','');`);
    event(db, 1, "functional", OLD, "c", "read");
    event(db, 2, "functional", OLD, "c", "write");
    event(db, 3, "functional", OLD, "c", "protected");
    const dry = await pruneEvents({ dbPath, now: NOW });
    const applied = await pruneEvents({ dbPath, now: NOW, apply: true });
    for (const [rule, count] of [["tracker_sync_history", 1], ["pi_terminal_actions", 2]] as const) {
      expect(dry.rules.find((row) => row.rule === rule)?.matched_rows).toBe(count);
      expect(applied.rules.find((row) => row.rule === rule)?.modified_rows).toBe(count);
    }
    expect(db.query("select id from pi_action_events").all()).toEqual([{ id: 3 }]);
    expect(db.query("select id from tracker_sync_events").all()).toEqual([{ id: 2 }]);
  } finally { db.close(); }
});
