import { tailChecksum, jsonlFileDescriptors, scanFile, openWritable, createSchema, fileRows, deleteFileRows, upsertFile, writeMetrics, storedMetrics, cleanupAbandonedIndexes, removeSQLiteFiles, removeSQLiteSidecars, acquireLock, BUCKET_QUERY } from "./usageIndexStore.ts";
import type { UsageMeta, RateLimits, TokenInfo, TokenUsage, UsageBucket, UsageRecord } from "./types.ts";
import { timestamp } from "./helpers.ts";
import { Database } from "bun:sqlite";
import { existsSync, statSync, type Stats } from "node:fs";
import { rename, mkdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export const USAGE_INDEX_VERSION = 1;

export const TAIL_BYTES = 4096;

export const MAX_LINE_BYTES = 64 * 1024 * 1024;

export const READ_CHUNK_BYTES = 64 * 1024;

export const LOCK_STALE_MS = 10 * 60 * 1000;

export const WORKER_TIMEOUT_MS = 30 * 60 * 1000;

export const DEFAULT_RECENT_RECORD_LIMIT = 1000;

export type UsageIndexMetrics = {
  bytes_read: number;
  corrupt_lines: number;
  files_incremental: number;
  files_reused: number;
  files_scanned: number;
  files_total: number;
  index_hits: number;
  index_rebuilds: number;
};

export type FileDescriptor = { inode: string; mtimeMs: number; path: string; size: number };

export type FileRow = FileDescriptor & {
  corruptLines: number;
  lastMeta: UsageMeta;
  offset: number;
  tailChecksum: string;
};

export type QueryState = { lastError?: string; refreshing: boolean };

export type RefreshOptions = { forceRebuild?: boolean; verifiedIndexIdentity?: string };

export type RefreshResult = { indexIdentity?: string; metrics: UsageIndexMetrics };

export function emptyMeta(): UsageMeta {
  return { cwd: "", id: "" };
}

export type StoredFileRow = {
  corrupt_lines: number;
  inode: string;
  last_cwd: string;
  last_session_id: string;
  mtime_ms: number;
  offset: number;
  path: string;
  size: number;
  tail_checksum: string;
};

export type UsageRow = {
  cached_input_tokens: number;
  input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
  total_tokens: number;
};

export type BucketRow = UsageRow & { cwd: string; events: number; session_id: string; timestamp_ms: number };

export type EventRow = UsageRow & {
  byte_offset: number;
  cwd: string;
  info_json: string | null;
  limits_json: string | null;
  path: string;
  session_id: string;
  timestamp: string;
  timestamp_ms: number;
};

export function metadata(db: Database, key: string): string {
  return db.query<{ value: string }, [string]>("select value from metadata where key=?").get(key)?.value ?? "";
}

export function metadataNumber(db: Database, key: string): number {
  const value = Number(metadata(db, key));
  return Number.isFinite(value) ? value : 0;
}

export function setMetadata(db: Database, key: string, value: string): void {
  db.query("insert into metadata(key,value) values(?,?) on conflict(key) do update set value=excluded.value").run(key, value);
}

export function scalarNumber(db: Database, sql: string): number {
  const row = db.query<Record<string, unknown>, []>(sql).get() ?? {};
  const value = Number(Object.values(row)[0]);
  return Number.isFinite(value) ? value : 0;
}

export function scalarText(db: Database, sql: string): string {
  const row = db.query<Record<string, unknown>, []>(sql).get() ?? {};
  return String(Object.values(row)[0] ?? "");
}

// 校验结果只复用于相同的数据库及 WAL；外部写入、替换或删除会使指纹失效。
export function usageIndexIdentity(indexPath: string): string | undefined {
  try {
    const file = statSync(indexPath);
    if (!file.isFile()) return undefined;
    const identity = (value: Stats) => `${value.dev}:${value.ino}:${value.size}:${value.mtimeMs}:${value.ctimeMs}`;
    let wal = "";
    try {
      wal = identity(statSync(`${indexPath}-wal`));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
    }
    return `${identity(file)}|${wal}`;
  } catch {
    return undefined;
  }
}

export function usageIndexIsValid(indexPath: string, root: string, verifiedIdentity?: string): boolean {
  if (!existsSync(indexPath)) return false;
  let db: Database | undefined;
  try {
    db = new Database(indexPath, { readonly: true, strict: true });
    const version = scalarNumber(db, "pragma user_version");
    const source = metadata(db, "source_root");
    if (version !== USAGE_INDEX_VERSION || source !== root) return false;
    // Reader 已完整校验的同一索引无需在每个短命 worker 中再次遍历历史数据。
    if (verifiedIdentity && usageIndexIdentity(indexPath) === verifiedIdentity) return true;
    return scalarText(db, "pragma quick_check") === "ok";
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

export async function rebuildIndex(root: string, indexPath: string): Promise<UsageIndexMetrics> {
  await cleanupAbandonedIndexes(indexPath);
  const temp = `${indexPath}.tmp-${process.pid}-${Date.now()}`;
  await removeSQLiteFiles(temp);
  const db = openWritable(temp, false);
  try {
    createSchema(db, root);
    const metrics = await applyFilesystemSnapshot(db, root, true);
    db.run("pragma wal_checkpoint(truncate)");
    db.close();
    await removeSQLiteSidecars(indexPath);
    await rename(temp, indexPath);
    return metrics;
  } catch (error) {
    try { db.run("rollback"); } catch { /* no active transaction */ }
    try { db.close(); } catch { /* already closed */ }
    await removeSQLiteFiles(temp);
    throw error;
  }
}

export async function updateIndex(root: string, indexPath: string): Promise<UsageIndexMetrics> {
  const db = openWritable(indexPath, true);
  try {
    return await applyFilesystemSnapshot(db, root, false);
  } finally {
    db.close();
  }
}

export async function applyFilesystemSnapshot(db: Database, root: string, rebuilt: boolean): Promise<UsageIndexMetrics> {
  const descriptors = await jsonlFileDescriptors(root);
  const previous = fileRows(db);
  const metrics: UsageIndexMetrics = {
    bytes_read: 0,
    corrupt_lines: 0,
    files_incremental: 0,
    files_reused: 0,
    files_scanned: 0,
    files_total: descriptors.length,
    index_hits: 0,
    index_rebuilds: rebuilt ? 1 : 0
  };
  const plans = await Promise.all(descriptors.map(async (descriptor) => ({
    descriptor,
    mode: await updateMode(descriptor, previous.get(descriptor.path))
  })));

  db.run("begin immediate");
  try {
    const livePaths = new Set(descriptors.map((item) => item.path));
    for (const path of previous.keys()) {
      if (!livePaths.has(path)) deleteFileRows(db, path);
    }
    for (const plan of plans) {
      const old = previous.get(plan.descriptor.path);
      if (plan.mode === "reuse" && old) {
        metrics.files_reused += 1;
        metrics.corrupt_lines += old.corruptLines;
        continue;
      }
      if (plan.mode === "scan") {
        deleteFileRows(db, plan.descriptor.path);
        metrics.files_scanned += 1;
      } else {
        metrics.files_incremental += 1;
      }
      const start = plan.mode === "append" ? old?.offset ?? 0 : 0;
      const initialMeta = plan.mode === "append" ? old?.lastMeta ?? emptyMeta() : emptyMeta();
      const initialCorrupt = plan.mode === "append" ? old?.corruptLines ?? 0 : 0;
      const scan = await scanFile(db, plan.descriptor, start, initialMeta, initialCorrupt);
      metrics.bytes_read += scan.bytesRead;
      metrics.corrupt_lines += scan.corruptLines;
      upsertFile(db, plan.descriptor, scan);
    }
    writeMetrics(db, root, metrics);
    db.run("commit");
    return metrics;
  } catch (error) {
    db.run("rollback");
    throw error;
  }
}

export async function updateMode(descriptor: FileDescriptor, old: FileRow | undefined): Promise<"append" | "reuse" | "scan"> {
  if (!old) return "scan";
  if (descriptor.inode !== old.inode) return "scan";
  if (descriptor.size === old.size && descriptor.mtimeMs === old.mtimeMs) return "reuse";
  if (descriptor.size <= old.size || descriptor.mtimeMs < old.mtimeMs) return "scan";
  return await tailChecksum(descriptor.path, old.offset) === old.tailChecksum ? "append" : "scan";
}

export async function refreshUsageIndex(
  root: string,
  indexPath: string,
  options: RefreshOptions = {}
): Promise<UsageIndexMetrics> {
  return (await refreshUsageIndexWithIdentity(root, indexPath, options)).metrics;
}

export async function refreshUsageIndexWithIdentity(
  root: string,
  indexPath: string,
  options: RefreshOptions = {}
): Promise<RefreshResult> {
  await mkdir(dirname(indexPath), { recursive: true });
  const release = await acquireLock(`${indexPath}.lock`);
  try {
    const rebuild = options.forceRebuild || !usageIndexIsValid(indexPath, root, options.verifiedIndexIdentity);
    const metrics = rebuild ? await rebuildIndex(root, indexPath) : await updateIndex(root, indexPath);
    // 持锁记录已完成刷新对应的指纹，避免 Reader 误信刷新之后的外部写入。
    return { indexIdentity: usageIndexIdentity(indexPath), metrics };
  } finally {
    await release();
  }
}

export async function refreshUsageIndexInWorker(
  root: string,
  indexPath: string,
  options: RefreshOptions = {}
): Promise<RefreshResult> {
  const workerArgs = ["__usage-index-worker", root, indexPath, options.forceRebuild ? "1" : "0", String(process.pid), options.verifiedIndexIdentity ?? ""];
  const command = basename(process.execPath).startsWith("bun")
    ? [process.execPath, join(import.meta.dir, "../main.ts"), ...workerArgs]
    : [process.execPath, ...workerArgs];
  const child = Bun.spawn({
    cmd: command,
    env: workerEnvironment(),
    stderr: "pipe",
    stdout: "pipe"
  });
  const timeout = setTimeout(() => child.kill(), WORKER_TIMEOUT_MS);
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited
  ]).finally(() => clearTimeout(timeout));
  if (exitCode !== 0) throw new Error(`usage index worker failed (${exitCode}): ${stderr.trim() || stdout.trim()}`);
  const parsed = JSON.parse(stdout) as { indexIdentity?: string; metrics?: UsageIndexMetrics; ok?: boolean };
  if (!parsed.ok || !parsed.metrics) throw new Error("usage index worker returned an invalid result");
  return { indexIdentity: parsed.indexIdentity, metrics: parsed.metrics };
}

export function workerEnvironment(): Record<string, string> {
  return Object.fromEntries(["HOME", "PATH", "TMPDIR", "TZ"]
    .map((key) => [key, Bun.env[key] ?? ""])
    .filter(([, value]) => value !== ""));
}

export function queryUsageIndex(
  indexPath: string,
  root: string,
  recentLimit: number,
  state: QueryState
): {
  buckets: UsageBucket[];
  cache: UsageIndexMetrics;
  freshness: {
    corrupt_lines: number;
    indexed_at: string;
    index_path: string;
    index_version: number;
    last_error?: string;
    state: "fresh" | "refreshing" | "stale";
  };
  latestLimits?: UsageRecord;
  latestUsage?: UsageRecord;
  recent: UsageRecord[];
} {
  const db = new Database(indexPath, { readonly: true, strict: true });
  try {
    if (scalarNumber(db, "pragma user_version") !== USAGE_INDEX_VERSION || metadata(db, "source_root") !== root) {
      throw new Error("usage index schema or source mismatch");
    }
    const metrics = storedMetrics(db);
    metrics.index_hits += 1;
    const buckets = db.query<BucketRow, []>(BUCKET_QUERY).all().map(bucketFromRow);
    const latestUsage = latestRecord(db, "info_json is not null", "path asc, byte_offset asc");
    const latestLimits = latestRecord(db, "limits_json is not null", "path asc, byte_offset asc");
    const recent = recentRecords(db, recentLimit > 0 ? recentLimit : DEFAULT_RECENT_RECORD_LIMIT);
    const indexedAt = metadata(db, "indexed_at");
    return {
      buckets,
      cache: metrics,
      freshness: {
        corrupt_lines: metrics.corrupt_lines,
        indexed_at: indexedAt,
        index_path: indexPath,
        index_version: USAGE_INDEX_VERSION,
        ...(state.lastError ? { last_error: state.lastError } : {}),
        state: state.refreshing ? "refreshing" : state.lastError ? "stale" : "fresh"
      },
      latestLimits,
      latestUsage,
      recent
    };
  } finally {
    db.close();
  }
}

export function latestRecord(db: Database, where: string, tieOrder: string): UsageRecord | undefined {
  // 先沿现有索引定位最新时间，再按原有规则处理同一时间的记录，避免全表排序。
  const row = db.query<EventRow, []>(`
    select * from events where ${where} and timestamp_ms=(
      select timestamp_ms from events where ${where}
      order by timestamp_ms desc, path desc, byte_offset desc limit 1
    )
    order by ${tieOrder} limit 1
  `).get();
  return row ? recordFromRow(row) : undefined;
}

export function recentRecords(db: Database, limit: number): UsageRecord[] {
  const rows = db.query<EventRow, [number]>(`
    select * from events
    order by timestamp_ms desc, path desc, byte_offset desc limit ?
  `).all(limit);
  rows.reverse();
  return rows.map(recordFromRow);
}

export function recordFromRow(row: EventRow): UsageRecord {
  const info = parseObject(row.info_json) as TokenInfo | undefined;
  const limits = parseObject(row.limits_json) as RateLimits | undefined;
  return {
    event: {
      timestamp: row.timestamp,
      type: "event_msg",
      payload: {
        type: "token_count",
        ...(info ? { info } : {}),
        ...(limits ? { rate_limits: limits } : {})
      }
    },
    meta: { cwd: row.cwd, id: row.session_id }
  };
}

export function bucketFromRow(row: BucketRow): UsageBucket {
  return {
    events: row.events,
    meta: { cwd: row.cwd, id: row.session_id },
    timestamp: new Date(row.timestamp_ms).toISOString(),
    usage: usageFromRow(row)
  };
}

export function usageFromRow(row: UsageRow): TokenUsage {
  return {
    cached_input_tokens: row.cached_input_tokens,
    input_tokens: row.input_tokens,
    output_tokens: row.output_tokens,
    reasoning_output_tokens: row.reasoning_output_tokens,
    total_tokens: row.total_tokens
  };
}

export function parseObject(value: string | null): Record<string, unknown> | undefined {
  if (!value) return undefined;
  const parsed = JSON.parse(value);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : undefined;
}
