import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runCli } from "../../cli/command.ts";
import { pruneEvents } from "./prune.ts";
import { seedPruneDatabase } from "./pruneRealFixture.ts";
const NOW = "2026-11-07T00:00:00Z", now = Date.parse(NOW);
const roots: string[] = [];
function root() { const dir = mkdtempSync(join(tmpdir(), "prune-orphans-")); roots.push(dir); return dir; }
afterEach(() => { while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true }); });
function file(path: string, body: string, age = 7_200_000) {
  mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body);
  const time = new Date(now - age); utimesSync(path, time, time);
}

test("R6 deletes missing-source compact/compat rows and releases payloads in the same run with matching preview", async () => {
  const database = await seedPruneDatabase(root(), 5), db = database.sqlite;
  try {
    db.run("delete from issue_events where id in (1,3)");
    db.run(`insert into event_summary_projection_compat_modes(source_event_id,payload_mode,reason)
      values(1,'stored_reference','fixture'),(2,'stored_reference','fixture'),(3,'stored_reference','fixture'),(5,'stored_reference','fixture')`);
    const before = db.query("select * from event_summary_projection_compact order by source_event_id").all();
    const dry = await pruneEvents({ dbPath: database.path, now: NOW });
    expect(dry.rules.find((r) => r.rule === "orphan_projection_rows")).toMatchObject({ matched_rows: 2, modified_rows: 0 });
    expect(dry.rules.find((r) => r.rule === "orphan_projection_payloads")).toMatchObject({ matched_rows: 3, modified_rows: 0 });
    expect(db.query("select * from event_summary_projection_compact order by source_event_id").all()).toEqual(before);
    const applied = await pruneEvents({ dbPath: database.path, now: NOW, apply: true, batchSize: 1 });
    for (const name of ["orphan_projection_rows", "orphan_projection_payloads"]) {
      expect(applied.rules.find((r) => r.rule === name)!.modified_rows)
        .toBe(dry.rules.find((r) => r.rule === name)!.matched_rows);
    }
    expect(db.query("select source_event_id from event_summary_projection_compact order by source_event_id").all())
      .toEqual([{ source_event_id: 2 }, { source_event_id: 4 }]);
    expect(db.query("select source_event_id from event_summary_projection_compat_modes").all()).toEqual([{ source_event_id: 2 }]);
    expect(db.query("select payload_ref from event_summary_projection_payloads order by payload_ref").all())
      .toEqual([{ payload_ref: 2 }, { payload_ref: 4 }]);
    expect(db.query("pragma foreign_key_check").all()).toEqual([]);
    const again = await pruneEvents({ dbPath: database.path, now: NOW, apply: true });
    expect(again.rules.every((r) => r.modified_rows === 0)).toBe(true);
    expect(again.orphan_files.deleted).toBe(0);
  } finally { database.close(); }
});

test("R6 rechecks source existence inside its batch transaction and retains compat rows for a restored source", async () => {
  const database = await seedPruneDatabase(root(), 5), db = database.sqlite;
  try {
    db.run("delete from issue_events where id=1");
    db.run("insert into event_summary_projection_compat_modes values(1,'stored_reference','fixture')");
    let restored = false;
    const report = await pruneEvents({ dbPath: database.path, now: NOW, apply: true,
      beforeBatch: (rule) => {
        if (rule !== "orphan_projection_rows" || restored) return;
        restored = true;
        db.run(`insert into issue_events(id,issue_id,type,payload,created_at)
          values(1,1,'issue.log','{"raw_method":"turn/completed"}',?)`, [NOW]);
      }
    });
    expect(restored).toBe(true);
    expect(report.rules.find((r) => r.rule === "orphan_projection_rows")).toMatchObject({ matched_rows: 1, modified_rows: 0 });
    expect(db.query("select source_event_id from event_summary_projection_compact where source_event_id=1").get())
      .toEqual({ source_event_id: 1 });
    expect(db.query("select source_event_id from event_summary_projection_compat_modes").all()).toEqual([{ source_event_id: 1 }]);
    expect(db.query("pragma foreign_key_check").all()).toEqual([]);
  } finally { database.close(); }
});

test("R7 protects referenced/recent files and symlinks, previews bytes, deletes old orphans and empty subdirectories", async () => {
  const dir = root(), database = await seedPruneDatabase(dir, 0), logRoot = join(dir, "artifacts/issue-logs");
  try {
    const old = join(logRoot, "unused/deep/old.gz"), old2 = join(logRoot, "unused/second.gz");
    const recent = join(logRoot, "fresh/new.gz"), boundary = join(logRoot, "fresh/boundary.gz");
    const ref = `artifacts/issue-logs/aa/${"a".repeat(64)}.json.gz`, referenced = join(dir, ref);
    file(old, "abcde"); file(old2, "abcdef"); file(recent, "new", 1_800_000); file(boundary, "boundary", 3_600_000);
    file(referenced, "referenced");
    database.sqlite.run(`insert into issue_events(issue_id,type,payload,created_at) values(1,'issue.log',?,?)`,
      [JSON.stringify({ raw_method: "turn/completed", issue_log_artifact: { ref } }), NOW]);
    const outside = join(root(), "outside.gz"); file(outside, "outside");
    symlinkSync(outside, join(logRoot, "outside-link.gz")); symlinkSync(dirname(outside), join(logRoot, "outside-dir"), "dir");
    mkdirSync(join(logRoot, "empty/subdirectory"), { recursive: true });
    mkdirSync(join(logRoot, "just-created"), { recursive: true });
    // 目录时间在创建子项之后统一调旧；just-created 保持当前时间，模拟 Core 刚 mkdir 还没写文件。
    const aged = new Date(Date.parse(NOW) - 7_200_000);
    for (const path of ["unused/deep", "unused", "empty/subdirectory", "empty"]) utimesSync(join(logRoot, path), aged, aged);
    const dry = await pruneEvents({ dbPath: database.path, now: NOW });
    expect(dry.orphan_files).toEqual({ matched: 2, bytes: 11, deleted: 0 });
    expect(dry.rules.at(-1)).toEqual({ rule: "orphan_artifact_files", matched_rows: 2, bytes: 11, modified_rows: 0 });
    for (const path of [old, old2, recent, boundary, referenced, outside, join(logRoot, "empty/subdirectory")]) expect(existsSync(path)).toBe(true);
    let human = "";
    expect(await runCli(["maintenance", "events", "prune", "--db", database.path, "--now", NOW],
      { write: (text) => { human += text; } }, { write: () => {} })).toBe(0);
    expect(human).toContain("orphan_artifact_files matched_rows=2 bytes=11 modified_rows=0");
    const applied = await pruneEvents({ dbPath: database.path, now: NOW, apply: true });
    expect(applied.orphan_files).toEqual({ matched: 2, bytes: 11, deleted: 2 });
    expect(applied.rules.at(-1)!.modified_rows).toBe(2);
    for (const path of [old, old2, join(logRoot, "unused"), join(logRoot, "empty")]) expect(existsSync(path)).toBe(false);
    for (const path of [logRoot, recent, boundary, referenced, outside, join(logRoot, "outside-link.gz"), join(logRoot, "outside-dir"),
      join(logRoot, "just-created")]) expect(existsSync(path)).toBe(true);
    expect(readFileSync(outside, "utf8")).toBe("outside");
    const again = await pruneEvents({ dbPath: database.path, now: NOW, apply: true });
    expect(again.rules.every((r) => r.modified_rows === 0)).toBe(true);
    expect(again.orphan_files).toEqual({ matched: 0, bytes: 0, deleted: 0 });
  } finally { database.close(); }
});

test("R7 skips a symlink at the issue-logs root itself", async () => {
  const dir = root(), database = await seedPruneDatabase(dir, 0), outside = root();
  try {
    file(join(outside, "old.gz"), "outside");
    mkdirSync(join(dir, "artifacts"), { recursive: true });
    symlinkSync(outside, join(dir, "artifacts/issue-logs"), "dir");
    const report = await pruneEvents({ dbPath: database.path, now: NOW, apply: true });
    expect(report.orphan_files).toEqual({ matched: 0, bytes: 0, deleted: 0 });
    expect(existsSync(join(outside, "old.gz"))).toBe(true);
  } finally { database.close(); }
});

test("real schema: 20k missing-source compact rows prune in under 5s with short transactions", async () => {
  const database = await seedPruneDatabase(root(), 20_000), db = database.sqlite;
  try {
    db.run("delete from issue_events");
    const dry = await pruneEvents({ dbPath: database.path, now: NOW });
    expect(dry.rules.find((r) => r.rule === "orphan_projection_rows")!.matched_rows).toBe(20_000);
    expect(dry.rules.find((r) => r.rule === "orphan_projection_payloads")!.matched_rows).toBe(20_000);
    const times: number[] = [], start = performance.now();
    const applied = await pruneEvents({ dbPath: database.path, now: NOW, apply: true, onBatch: (ms) => times.push(ms) });
    const elapsed = performance.now() - start, maxBatch = Math.max(...times);
    expect(elapsed).toBeLessThan(5000); expect(maxBatch).toBeLessThan(500); // 本机远低于 100ms，共享 CI 机器到过 139ms
    expect(applied.rules.find((r) => r.rule === "orphan_projection_rows")!.modified_rows).toBe(20_000);
    expect(applied.rules.find((r) => r.rule === "orphan_projection_payloads")!.modified_rows).toBe(20_000);
    expect(db.query("select count(*) n from event_summary_projection_compact").get()).toEqual({ n: 0 });
    expect(db.query("select count(*) n from event_summary_projection_payloads").get()).toEqual({ n: 0 });
    expect(db.query("pragma foreign_key_check").all()).toEqual([]);
    const again = await pruneEvents({ dbPath: database.path, now: NOW, apply: true });
    expect(again.rules.every((r) => r.modified_rows === 0)).toBe(true);
    console.log(`prune orphan 20k: apply=${elapsed.toFixed(1)}ms maxBatch=${maxBatch.toFixed(1)}ms`);
  } finally { database.close(); }
}, 15_000);
