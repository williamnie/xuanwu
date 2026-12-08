import { databaseSpaceStats, runVacuum, walCheckpoint } from "../../db/repositories/eventMaintenance.ts";
/**
 * Core can reuse a content-addressed artifact between the reference scan and file deletion.
 * This very small race can remove a newly reused file; run at low traffic.
 */
import type { Database } from "bun:sqlite";
import { collectArtifacts, removeArtifacts } from "./pruneArtifacts.ts";
import { existingDatabasePath, openReadonly, openWritable } from "./common.ts";
import { pruneOrphanArtifactFiles, type OrphanFileReport } from "./pruneOrphanArtifacts.ts";
import { orphanPayloadRule, orphanProjectionRule, pruneRules, type PruneRule } from "./pruneRules.ts";
import { bt } from "../../i18n/text.ts";

export type PruneInput = {
  dbPath: string; apply?: boolean; days?: number; debugDays?: number; guardianDays?: number;
  now?: string; batchSize?: number;
  /** Test-only observer of successful immediate transaction duration. */
  onBatch?: (ms: number) => void;
  /** Test-only hook between reading candidates and acquiring the batch writer lock. */
  beforeBatch?: (rule: string) => void;
};
type RuleReport = { rule: string; matched_rows: number; bytes: number; modified_rows: number };
export type PruneReport = Record<string, unknown> & {
  operation: string; dry_run: boolean; rules: RuleReport[];
  artifacts: { deleted: number; missing: number; skipped: number };
  hint: string;
  orphan_files: OrphanFileReport;
};

export class PruneError extends Error {
  constructor(public readonly report: PruneReport, cause: unknown) {
    super(`events prune stopped: ${cause instanceof Error ? cause.message : String(cause)}; partial report=${JSON.stringify(report)}`, { cause });
  }
}

export async function pruneEvents(input: PruneInput): Promise<PruneReport> {
  const now = new Date(input.now ?? Date.now());
  if (!Number.isFinite(now.getTime())) throw new Error("--now must be a valid ISO timestamp");
  const cutoff = (days: number | undefined, fallback: number) => {
    const value = days ?? fallback;
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error("retention days must be a positive integer");
    const date = new Date(now.getTime() - value * 86_400_000);
    if (!Number.isFinite(date.getTime())) throw new Error("retention cutoff is out of range");
    return date.toISOString();
  };
  const rules = pruneRules(cutoff(input.days, 30), cutoff(input.debugDays, 14), cutoff(input.guardianDays, 7), {
    day: cutoff(undefined, 1), fortnight: cutoff(undefined, 14), twoMonths: cutoff(undefined, 60), quarter: cutoff(undefined, 90)
  });
  const size = input.batchSize ?? 500;
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error("--batch-size must be a positive integer");
  const dbPath = existingDatabasePath(input.dbPath);
  const db = input.apply ? openWritable(dbPath) : openReadonly(dbPath);
  const report: PruneReport = {
    operation: "events_prune", dry_run: !input.apply, generated_at: now.toISOString(), rules: [],
    artifacts: { deleted: 0, missing: 0, skipped: 0 }, orphan_files: { matched: 0, bytes: 0, deleted: 0 },
    hint: bt("b.events.maintenance.prune.1", { value: JSON.stringify(dbPath) })
  };
  try {
    db.run("pragma busy_timeout=250");
    if (!db.query("select 1 from sqlite_master where type='index' and name='idx_event_summary_projection_compact_payload'").get()) {
      throw new Error(bt("b.events.maintenance.prune.2"));
    }
    // The main connection stays SQLITE_OPEN_READONLY; only the separate temp database is writable.
    if (!input.apply) db.run("pragma query_only=off");
    const artifacts = new Set<string>();
    const tables = new Set(db.query<{ name: string }, []>("select name from sqlite_master where type='table'").all().map((row) => row.name));
    for (const rule of rules.filter((rule) => tables.has(rule.table))) {
      const stats = measure(db, rule);
      report.rules.push(stats);
      if (input.apply) {
        await applyRule(db, rule, stats, size, (payloads) => collectArtifacts(payloads, artifacts, report.artifacts), input.onBatch, input.beforeBatch);
        if (rule.table === "issue_events") {
          removeArtifacts(db, dbPath, artifacts, report.artifacts);
          artifacts.clear();
        }
      }
    }
    if (!input.apply) prepareLiveRefs(db, rules.filter((rule) => rule.table === "issue_events").map((rule) => rule.where));
    const orphan = input.apply ? orphanPayloadRule : {
      ...orphanPayloadRule,
      where: "not exists (select 1 from prune_live_refs c where c.payload_ref=event_summary_projection_payloads.payload_ref)"
    };
    const stats = measure(db, orphan);
    report.rules.push(stats);
    if (input.apply) await applyRule(db, orphan, stats, size, () => {}, input.onBatch, input.beforeBatch);
    const files = { rule: "orphan_artifact_files", matched_rows: 0, bytes: 0, modified_rows: 0 };
    report.rules.push(files);
    pruneOrphanArtifactFiles(db, dbPath, now, Boolean(input.apply), report.orphan_files, files);
    if (input.apply) {
      const before = walCheckpoint(db, "truncate");
      if (before.busy === 0 && databaseSpaceStats(db).auto_vacuum === 2) runVacuum(db, { mode: "incremental", enableIncremental: false });
      report.reclaim = { checkpoint: walCheckpoint(db, "truncate"), auto_vacuum: databaseSpaceStats(db).auto_vacuum };
    }
    return report;
  } catch (error) {
    throw new PruneError(report, error);
  } finally {
    try {
      db.run("drop table if exists temp.prune_live_refs");
      db.run("drop table if exists temp.prune_r1_ids");
    } finally { db.close(); }
  }
}

function measure(db: Database, rule: PruneRule): RuleReport {
  const row = db.query<{ rows: number; bytes: number }, []>(
    `select count(*) rows, coalesce(sum(${rule.bytes}),0) bytes from ${rule.table} where ${rule.where}`
  ).get()!;
  return { rule: rule.name, matched_rows: row.rows, bytes: row.bytes, modified_rows: 0 };
}

async function retryBusy<T>(run: () => T): Promise<T> {
  for (let retry = 0; ; retry++) {
    try { return run(); } catch (error) {
      const code = (error as { code?: string }).code ?? "";
      if (!code.startsWith("SQLITE_BUSY") || retry >= 5) throw error;
      await Bun.sleep(200);
    }
  }
}

function prepareLiveRefs(db: Database, issueEventRules: string[]): void {
  db.run("create temp table prune_live_refs(payload_ref integer primary key)");
  db.run("create temp table prune_r1_ids(id integer primary key)");
  for (const where of issueEventRules) db.run(`insert or ignore into prune_r1_ids select id from issue_events where ${where}`);
  db.run(`insert or ignore into prune_r1_ids select source_event_id from event_summary_projection_compact
    where ${orphanProjectionRule.where}`);
  db.run(`insert or ignore into prune_live_refs select payload_ref from event_summary_projection_compact c
    where not exists (select 1 from prune_r1_ids r where r.id=c.source_event_id)`);
}

async function applyRule(db: Database, rule: PruneRule, stats: RuleReport, size: number,
  committed: (payloads: string[]) => void, onBatch?: (ms: number) => void,
  beforeBatch?: (rule: string) => void): Promise<void> {
  type Row = { key: string | number; payload: string };
  const legacy = rule.table === "issue_events" && Boolean(db.query(
    "select 1 from sqlite_master where type='table' and name='event_summary_projection'").get());
  // Read candidates without taking the writer lock; the primary-key range advances each page.
  let last: string | number = ["pi_actions", "pi_memory_owner_turns", "automation_definitions"].includes(rule.table) ? "" : 0;
  const page = db.query<Row, [string | number, number]>(
    `select ${rule.key} as key, ${rule.table === "issue_events" ? "payload" : "''"} as payload
     from ${rule.table} ${rule.table === "pi_actions" ? "" : "not indexed"} where ${rule.key}>? and (${rule.where}) order by ${rule.key} limit ?`);
  for (;;) {
    const candidates = await retryBusy(() => page.all(last, size));
    if (!candidates.length) break;
    last = candidates[candidates.length - 1]!.key;
    const keys = candidates.map((row) => row.key);
    const placeholders = keys.map(() => "?").join(",");
    const batch = db.transaction(() => {
      // Recheck only these primary keys, including issue status changes since the candidate read.
      const rows = db.query<Row, Array<string | number>>(`select ${rule.key} as key,
        ${rule.table === "issue_events" ? "payload" : "''"} as payload from ${rule.table}
        where ${rule.key} in (${placeholders}) and (${rule.where})`).all(...keys);
      if (!rows.length) return { changed: 0, payloads: [] as string[] };
      const eligible = rows.map((row) => row.key), marks = eligible.map(() => "?").join(",");
      if (rule.table === "issue_events") {
        for (const table of ["event_summary_projection_compact", "event_summary_projection_compat_modes"]) {
          db.run(`delete from ${table} where source_event_id in (${marks})`, eligible);
        }
        if (legacy) db.run(`delete from event_summary_projection where source='issue_events' and source_event_id in (${marks})`, eligible);
      }
      if (rule.name === "orphan_projection_rows") {
        db.run(`delete from event_summary_projection_compat_modes where source_event_id in (${marks})`, eligible);
      }
      if (rule.name === "pi_terminal_actions") db.run(`delete from pi_action_events where action_id in (${marks})`, eligible);
      if (rule.name === "completed_one_shot_automation") {
        for (const table of ["automation_run_events", "automation_events", "automation_trigger_configs", "automation_runs"]) {
          db.run(`delete from ${table} where automation_id in (${marks})`, eligible);
        }
      }
      // 单次自动化的子表已在当前写事务内清空，规则的 exists 此时不再成立。
      const condition = rule.name === "completed_one_shot_automation" ? "" : ` and (${rule.where})`;
      const result = db.run(`${rule.update ? `update ${rule.table} set ${rule.update}` : `delete from ${rule.table}`}
        where ${rule.key} in (${marks})${condition}`, eligible);
      return { changed: Number(result.changes), payloads: rule.table === "issue_events" ? rows.map((row) => row.payload) : [] };
    });
    beforeBatch?.(rule.name);
    const result = await retryBusy(() => {
      const start = performance.now();
      const result = batch.immediate();
      onBatch?.(performance.now() - start);
      return result;
    });
    stats.modified_rows += result.changed;
    committed(result.payloads);
    await Bun.sleep(5);
  }
}
