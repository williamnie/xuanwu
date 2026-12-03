import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createPiAction } from "../../db/repositories/pi.ts";
import { listPiHeartbeatTimeline } from "../../db/repositories/pi/heartbeatTimeline.ts";
import { collectArtifacts } from "./pruneArtifacts.ts";
import { pruneEvents } from "./prune.ts";
import { seedPruneDatabase } from "./pruneRealFixture.ts";
const roots: string[] = [];
const NOW = "2026-11-07T00:00:00Z";
function root() { const dir = mkdtempSync(join(tmpdir(), "prune-real-")); roots.push(dir); return dir; }
function sha(path: string) { return createHash("sha256").update(readFileSync(path)).digest("hex"); }
afterEach(() => { while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true }); });

test("real schema: indexed FK migration, dry-run file hashes, linear pruning and short writer transactions", async () => {
  const database = await seedPruneDatabase(root(), 20_000), dbPath = database.path;
  const index = database.sqlite.query(`pragma index_info(idx_event_summary_projection_compact_payload)`).all();
  expect(index).toMatchObject([{ name: "payload_ref" }]);
  // 116 建了这里要用的索引；之后的迁移照常追加，只要求 116 已经跑过。
  expect(database.sqlite.query("select id from schema_migrations where id=?").get("116_projection_payload_ref_index"))
    .toEqual({ id: "116_projection_payload_ref_index" });
  database.close();
  const before = sha(dbPath), start = performance.now();
  const dry = await pruneEvents({ dbPath, now: NOW });
  const dryMs = performance.now() - start;
  expect(dry.rules[0]!.matched_rows).toBe(12_000);
  expect(dry.rules.find((r) => r.rule === "orphan_projection_payloads")!.matched_rows).toBe(12_000);
  expect(sha(dbPath)).toBe(before);
  expect(dryMs).toBeLessThan(2000);
  const batchTimes: number[] = [], applyStart = performance.now();
  const applied = await pruneEvents({ dbPath, now: NOW, apply: true, onBatch: (ms) => batchTimes.push(ms) });
  const applyMs = performance.now() - applyStart, maxBatchMs = Math.max(...batchTimes);
  expect(applied.rules[0]!.modified_rows).toBe(12_000);
  expect(applied.rules.find((r) => r.rule === "orphan_projection_payloads")!.modified_rows).toBe(12_000);
  expect(batchTimes.length).toBe(48);
  expect(applyMs).toBeLessThan(5000); expect(maxBatchMs).toBeLessThan(500); // 本机约 30ms，共享 CI 机器到过 212ms
  console.log(`prune real 20k: dry-run=${dryMs.toFixed(1)}ms apply=${applyMs.toFixed(1)}ms maxBatch=${maxBatchMs.toFixed(1)}ms`);
}, 15_000);

test("real schema: R1 deletes compact rows, orphan payloads and artifact through a symlink state path", async () => {
  const dir = root(), database = await seedPruneDatabase(dir, 5);
  try {
    const hash = "a".repeat(64), ref = `artifacts/issue-logs/aa/${hash}.json.gz`, path = join(dir, ref);
    mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, "fixture");
    const marker = { schema_version: "issue-log-payload-artifact.v1", encoding: "gzip+json", ref,
      sha256: hash, bytes: 100, stored_bytes: 7 };
    database.sqlite.run("update issue_events set payload=? where id=1", [JSON.stringify({ raw_method: "item/completed", payload: { item_type: "commandExecution" }, issue_log_artifact: marker })]);
    database.sqlite.run(`insert into event_summary_projection_compat_modes(source_event_id,payload_mode,reason)
      values(1,'stored_reference','fixture')`);
    const alias = join(root(), "state"); symlinkSync(dir, alias, "dir");
    const report = await pruneEvents({ dbPath: join(alias, "runner.db"), now: NOW, apply: true, batchSize: 1 });
    expect(report.artifacts.deleted).toBe(1); expect(existsSync(path)).toBe(false);
    expect(database.sqlite.query("select source_event_id from event_summary_projection_compact order by source_event_id").all())
      .toEqual([{ source_event_id: 2 }, { source_event_id: 4 }]);
    expect(database.sqlite.query("select payload_ref from event_summary_projection_payloads order by payload_ref").all())
      .toEqual([{ payload_ref: 2 }, { payload_ref: 4 }]);
    expect(database.sqlite.query("select * from event_summary_projection_compat_modes").all()).toEqual([]);
    expect(database.sqlite.query("pragma foreign_key_check").all()).toEqual([]);
  } finally { database.close(); }
});

test("artifact collection skips malformed JSON and deduplicates refs", () => {
  const stats = { deleted: 0, missing: 0, skipped: 0 }, refs = new Set<string>();
  collectArtifacts(["invalid", "null", '{"issue_log_artifact":{"ref":"../outside"}}'], refs, stats);
  expect(stats.skipped).toBe(2); expect(refs.size).toBe(0);
});

test("real schema: rechecks live compact references when Core reuses an orphan before the batch", async () => {
  const database = await seedPruneDatabase(root(), 5);
  try {
    let reused = false;
    const report = await pruneEvents({ dbPath: database.path, now: NOW, apply: true,
      beforeBatch: (rule) => {
        if (rule !== "orphan_projection_payloads" || reused) return;
        reused = true;
        // A separate Core connection commits after candidates were read, before prune's write lock.
        database.transaction(() => {
          database.sqlite.run(`insert into issue_events(id,issue_id,type,payload,created_at)
            values(6,1,'issue.log','{"raw_method":"item/completed"}',?)`, [NOW]);
          database.sqlite.run(`insert into event_summary_projection_compact(source_event_id,issue_id,project_ref,
            run_ref,event_type_ref,payload_ref,source_payload_bytes,source_sha256,event_created_at)
            select 6,1,project_ref,run_ref,event_type_ref,1,source_payload_bytes,source_sha256,?
            from event_summary_projection_compact where source_event_id=2`, [NOW]);
        }).immediate();
      }
    });
    expect(reused).toBe(true);
    expect(report.rules.find((r) => r.rule === "orphan_projection_payloads")).toMatchObject({ matched_rows: 3, modified_rows: 2 });
    expect(database.sqlite.query("select payload_ref from event_summary_projection_payloads order by payload_ref").all())
      .toEqual([{ payload_ref: 1 }, { payload_ref: 2 }, { payload_ref: 4 }]);
    expect(database.sqlite.query("pragma foreign_key_check").all()).toEqual([]);
    expect(report.hint).toContain("建议在低峰期执行");
  } finally { database.close(); }
});

test("R5 keeps the Issue heartbeat relationship through pi_actions after audit deletion", async () => {
  const database = await seedPruneDatabase(root(), 5);
  try {
    const old = "2026-01-01T00:00:00Z";
    createPiAction(database, { id: "heartbeat-action", project_id: "p", issue_id: 1,
      heartbeat_id: "retained-heartbeat", action_type: "issue.create", status: "completed" });
    database.sqlite.run(`insert into pi_action_events(action_id,project_id,issue_id,heartbeat_id,event_type,created_at)
      values('heartbeat-action','p',1,'retained-heartbeat','execution_result',?)`, [old]);
    for (const heartbeat of ["retained-heartbeat", "unrelated-heartbeat"]) {
      database.sqlite.run(`insert into pi_heartbeat_events(heartbeat_id,project_id,event_type,created_at)
        values(?,'p','completed',?)`, [heartbeat, old]);
    }
    const report = await pruneEvents({ dbPath: database.path, now: NOW, apply: true });
    expect(report.rules.find((r) => r.rule === "pi_audit_history")!.modified_rows).toBe(1);
    expect(database.sqlite.query("select id from pi_action_events").all()).toEqual([]);
    expect(database.sqlite.query("select heartbeat_id from pi_actions where id='heartbeat-action'").get())
      .toEqual({ heartbeat_id: "retained-heartbeat" });
    const timeline = listPiHeartbeatTimeline(database, { issueId: 1 });
    expect(timeline.map((item) => ({ source: item.source, heartbeat_id: item.heartbeat_id })))
      .toEqual([{ source: "heartbeat", heartbeat_id: "retained-heartbeat" }]);
  } finally { database.close(); }
});
