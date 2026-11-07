import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../../db/database.ts";
import type { PruneReport } from "./prune.ts";
import { msUntilNextHour, runScheduledEventPrune, startDailyEventPrune } from "./pruneSchedule.ts";

const report = { operation: "events_prune", dry_run: false, rules: [{ rule: "issue_log_history", matched_rows: 2, bytes: 10, modified_rows: 2 }],
  artifacts: { deleted: 0, missing: 0, skipped: 0 }, orphan_files: { matched: 0, bytes: 0, deleted: 0 }, hint: "" } as PruneReport;

test("next run is the coming local 04:00, a full day away when it is exactly 04:00", () => {
  const at = (h: number, m = 0) => { const d = new Date(2026, 10, 7, h, m, 0, 0); return d; };
  expect(msUntilNextHour(at(3, 30))).toBe(30 * 60_000);
  expect(msUntilNextHour(at(4, 0))).toBe(24 * 3_600_000);
  expect(msUntilNextHour(at(23, 0))).toBe(5 * 3_600_000);
});

test("scheduled prune runs when idle and defers while a Run is in progress", async () => {
  const dir = mkdtempSync(join(tmpdir(), "prune-schedule-"));
  const database = await openDatabase({ stateDir: dir });
  try {
    const logs: Array<Record<string, unknown>> = [];
    let calls = 0;
    const prune = async () => { calls++; return report; };
    expect(await runScheduledEventPrune(database, { prune, log: (entry) => logs.push(entry) })).toBe(true);
    expect(calls).toBe(1);
    expect(logs.at(-1)).toMatchObject({ event: "events.prune_completed" });

    const t = new Date().toISOString();
    database.sqlite.run("insert into projects (id, name, cwd, created_at, updated_at) values ('p','p','/tmp',?,?)", [t, t]);
    database.sqlite.run(`insert into issues (project_id, title, status, priority, source_session_id, created_at, updated_at)
      values ('p','t','in_progress',0,'',?,?)`, [t, t]);
    expect(await runScheduledEventPrune(database, { prune, log: (entry) => logs.push(entry) })).toBe(false);
    expect(calls).toBe(1);
    expect(logs.at(-1)).toEqual({ event: "events.prune_deferred", reason: "active_runs" });
  } finally {
    database.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("XUANWU_EVENT_PRUNE=off disables the daily schedule", async () => {
  const dir = mkdtempSync(join(tmpdir(), "prune-schedule-off-"));
  const database = await openDatabase({ stateDir: dir });
  try {
    let calls = 0;
    const stop = startDailyEventPrune(database, { env: { XUANWU_EVENT_PRUNE: "off" }, prune: async () => { calls++; return report; } });
    stop();
    expect(calls).toBe(0);
  } finally {
    database.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
