import { TAIL_BYTES, type FileDescriptor, USAGE_INDEX_VERSION, type FileRow, type StoredFileRow, type UsageIndexMetrics, setMetadata, metadataNumber, READ_CHUNK_BYTES, MAX_LINE_BYTES, LOCK_STALE_MS } from "./usageIndex.ts";
import { extname, join, basename, dirname } from "node:path";
import { open, readdir, stat, readFile, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import type { TokenInfo, UsageMeta, TokenEvent } from "./types.ts";
import { tokenUsage, dayKey, timestamp, timestampMs } from "./helpers.ts";
import { Database } from "bun:sqlite";
import { cleanString as clean } from "../util/values.ts";

export async function jsonlFileDescriptors(root: string): Promise<FileDescriptor[]> {
  const paths: string[] = [];
  await collectJsonlFiles(root, paths);
  paths.sort();
  return await Promise.all(paths.map(async (path) => {
    const value = await stat(path);
    return { inode: String(value.ino), mtimeMs: value.mtimeMs, path, size: value.size };
  }));
}

export async function collectJsonlFiles(dir: string, files: string[]): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await collectJsonlFiles(path, files);
    else if (entry.isFile() && extname(entry.name) === ".jsonl") files.push(path);
  }
}

export async function tailChecksum(path: string, offset: number): Promise<string> {
  const start = Math.max(0, offset - TAIL_BYTES);
  const length = Math.max(0, offset - start);
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(length);
    if (length > 0) await handle.read(buffer, 0, length, start);
    return createHash("sha256").update(buffer).digest("hex");
  } finally {
    await handle.close();
  }
}

export const BUCKET_QUERY = `
  select cwd, session_id, min(timestamp_ms) as timestamp_ms,
    sum(events) as events,
    sum(cached_input_tokens) as cached_input_tokens,
    sum(input_tokens) as input_tokens,
    sum(output_tokens) as output_tokens,
    sum(reasoning_output_tokens) as reasoning_output_tokens,
    sum(total_tokens) as total_tokens
  from buckets group by day, cwd, session_id
  order by day asc, cwd asc, session_id asc
`;

export const INSERT_EVENT = `
  insert into events(
    path, byte_offset, timestamp_ms, timestamp, cwd, session_id, info_json, limits_json,
    cached_input_tokens, input_tokens, output_tokens, reasoning_output_tokens, total_tokens
  ) values(?,?,?,?,?,?,?,?,?,?,?,?,?)
`;

export const UPSERT_BUCKET = `
  insert into buckets(
    path, day, cwd, session_id, timestamp_ms, events,
    cached_input_tokens, input_tokens, output_tokens, reasoning_output_tokens, total_tokens
  ) values(?,?,?,?,?,?,?,?,?,?,?)
  on conflict(path, day, cwd, session_id) do update set
    timestamp_ms=min(timestamp_ms, excluded.timestamp_ms),
    events=events+excluded.events,
    cached_input_tokens=cached_input_tokens+excluded.cached_input_tokens,
    input_tokens=input_tokens+excluded.input_tokens,
    output_tokens=output_tokens+excluded.output_tokens,
    reasoning_output_tokens=reasoning_output_tokens+excluded.reasoning_output_tokens,
    total_tokens=total_tokens+excluded.total_tokens
`;

export const UPSERT_FILE = `
  insert into files(path,inode,size,mtime_ms,offset,tail_checksum,last_cwd,last_session_id,corrupt_lines)
  values(?,?,?,?,?,?,?,?,?)
  on conflict(path) do update set
    inode=excluded.inode,
    size=excluded.size,
    mtime_ms=excluded.mtime_ms,
    offset=excluded.offset,
    tail_checksum=excluded.tail_checksum,
    last_cwd=excluded.last_cwd,
    last_session_id=excluded.last_session_id,
    corrupt_lines=excluded.corrupt_lines
`;

export function compactInfo(info: TokenInfo): TokenInfo {
  return {
    last_token_usage: tokenUsage(info.last_token_usage),
    model_context_window: typeof info.model_context_window === "number" ? info.model_context_window : 0,
    total_token_usage: tokenUsage(info.total_token_usage)
  };
}

export function createSchema(db: Database, root: string): void {
  db.run(`
    create table metadata (key text primary key, value text not null);
    create table files (
      path text primary key,
      inode text not null,
      size integer not null,
      mtime_ms real not null,
      offset integer not null,
      tail_checksum text not null,
      last_cwd text not null,
      last_session_id text not null,
      corrupt_lines integer not null
    );
    create table events (
      path text not null,
      byte_offset integer not null,
      timestamp_ms integer not null,
      timestamp text not null,
      cwd text not null,
      session_id text not null,
      info_json text,
      limits_json text,
      cached_input_tokens integer not null,
      input_tokens integer not null,
      output_tokens integer not null,
      reasoning_output_tokens integer not null,
      total_tokens integer not null,
      primary key (path, byte_offset)
    ) without rowid;
    create index events_recent on events(timestamp_ms desc, path desc, byte_offset desc);
    create table buckets (
      path text not null,
      day text not null,
      cwd text not null,
      session_id text not null,
      timestamp_ms integer not null,
      events integer not null,
      cached_input_tokens integer not null,
      input_tokens integer not null,
      output_tokens integer not null,
      reasoning_output_tokens integer not null,
      total_tokens integer not null,
      primary key (path, day, cwd, session_id)
    ) without rowid;
  `);
  db.run(`pragma user_version = ${USAGE_INDEX_VERSION}`);
  setMetadata(db, "source_root", root);
}

export function openWritable(path: string, existing: boolean): Database {
  const db = new Database(path, { create: !existing, readwrite: true, strict: true });
  db.run("pragma busy_timeout = 5000");
  db.run(`pragma journal_mode = ${existing ? "wal" : "delete"}`);
  db.run("pragma synchronous = full");
  return db;
}

export function fileRows(db: Database): Map<string, FileRow> {
  const rows = db.query<StoredFileRow, []>("select * from files").all();
  return new Map(rows.map((row) => [row.path, {
    corruptLines: row.corrupt_lines,
    inode: row.inode,
    lastMeta: { cwd: row.last_cwd, id: row.last_session_id },
    mtimeMs: row.mtime_ms,
    offset: row.offset,
    path: row.path,
    size: row.size,
    tailChecksum: row.tail_checksum
  }]));
}

export function upsertFile(
  db: Database,
  descriptor: FileDescriptor,
  scan: { corruptLines: number; lastMeta: UsageMeta; offset: number; tailChecksum: string }
): void {
  db.query(UPSERT_FILE).run(
    descriptor.path,
    descriptor.inode,
    descriptor.size,
    descriptor.mtimeMs,
    scan.offset,
    scan.tailChecksum,
    scan.lastMeta.cwd,
    scan.lastMeta.id,
    scan.corruptLines
  );
}

export function deleteFileRows(db: Database, path: string): void {
  db.query("delete from events where path=?").run(path);
  db.query("delete from buckets where path=?").run(path);
  db.query("delete from files where path=?").run(path);
}

export function writeMetrics(db: Database, root: string, metrics: UsageIndexMetrics): void {
  setMetadata(db, "source_root", root);
  setMetadata(db, "indexed_at", new Date().toISOString());
  for (const [key, value] of Object.entries(metrics)) setMetadata(db, `metric.${key}`, String(value));
}

export function storedMetrics(db: Database): UsageIndexMetrics {
  return {
    bytes_read: metadataNumber(db, "metric.bytes_read"),
    corrupt_lines: metadataNumber(db, "metric.corrupt_lines"),
    files_incremental: metadataNumber(db, "metric.files_incremental"),
    files_reused: metadataNumber(db, "metric.files_reused"),
    files_scanned: metadataNumber(db, "metric.files_scanned"),
    files_total: metadataNumber(db, "metric.files_total"),
    index_hits: metadataNumber(db, "metric.index_hits"),
    index_rebuilds: metadataNumber(db, "metric.index_rebuilds")
  };
}

export async function scanFile(
  db: Database,
  descriptor: FileDescriptor,
  start: number,
  initialMeta: UsageMeta,
  initialCorrupt: number
): Promise<{ bytesRead: number; corruptLines: number; lastMeta: UsageMeta; offset: number; tailChecksum: string }> {
  const meta = { ...initialMeta };
  let corruptLines = initialCorrupt;
  let offset = start;
  let pending = Buffer.alloc(0);
  let pendingStart = start;
  let droppingOversize = false;
  if (descriptor.size <= start) {
    return {
      bytesRead: 0,
      corruptLines,
      lastMeta: meta,
      offset: start,
      tailChecksum: await tailChecksum(descriptor.path, start)
    };
  }
  const handle = await open(descriptor.path, "r");
  try {
    let position = start;
    while (position < descriptor.size) {
      const chunk = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, descriptor.size - position));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
      if (bytesRead <= 0) break;
      position += bytesRead;
      const value = bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead);
      pending = pending.length === 0 ? value : Buffer.concat([pending, value]);
      while (true) {
        const newline = pending.indexOf(0x0a);
        if (newline < 0) break;
        const line = pending.subarray(0, newline > 0 && pending[newline - 1] === 0x0d ? newline - 1 : newline);
        if (droppingOversize) {
          corruptLines += 1;
          droppingOversize = false;
        } else {
          corruptLines += processLine(db, descriptor.path, pendingStart, line, meta) ? 0 : 1;
        }
        const consumed = newline + 1;
        pendingStart += consumed;
        offset = pendingStart;
        pending = pending.subarray(consumed);
      }
      if (pending.length > MAX_LINE_BYTES) {
        pendingStart += pending.length;
        pending = Buffer.alloc(0);
        droppingOversize = true;
      }
    }
  } finally {
    await handle.close();
  }
  if (!droppingOversize && pending.length > 0) {
    const valid = processLine(db, descriptor.path, pendingStart, pending, meta);
    if (valid) offset = descriptor.size;
  }
  return {
    bytesRead: Math.max(0, descriptor.size - start),
    corruptLines,
    lastMeta: meta,
    offset,
    tailChecksum: await tailChecksum(descriptor.path, offset)
  };
}

export function processLine(db: Database, path: string, byteOffset: number, line: Buffer, meta: UsageMeta): boolean {
  const text = line.toString("utf8").trim();
  if (text === "") return true;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return false;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return true;
  const record = value as { payload?: { cwd?: unknown; id?: unknown; type?: unknown }; timestamp?: string; type?: unknown };
  if (record.type === "session_meta") {
    meta.cwd = clean(record.payload?.cwd);
    meta.id = clean(record.payload?.id);
    return true;
  }
  if (record.type !== "event_msg" || record.payload?.type !== "token_count") return true;
  const event = value as TokenEvent;
  insertEvent(db, path, byteOffset, event, meta);
  return true;
}

export function insertEvent(db: Database, path: string, byteOffset: number, event: TokenEvent, meta: UsageMeta): void {
  const at = timestamp(event);
  const atMs = timestampMs(event);
  const info = event.payload?.info;
  const limits = event.payload?.rate_limits;
  const usage = tokenUsage(info?.last_token_usage);
  db.query(INSERT_EVENT).run(
    path,
    byteOffset,
    atMs,
    at.toISOString(),
    meta.cwd,
    meta.id,
    info ? JSON.stringify(compactInfo(info)) : null,
    limits ? JSON.stringify(limits) : null,
    usage.cached_input_tokens,
    usage.input_tokens,
    usage.output_tokens,
    usage.reasoning_output_tokens,
    usage.total_tokens
  );
  if (!info) return;
  db.query(UPSERT_BUCKET).run(
    path,
    dayKey(at),
    meta.cwd,
    meta.id,
    atMs,
    1,
    usage.cached_input_tokens,
    usage.input_tokens,
    usage.output_tokens,
    usage.reasoning_output_tokens,
    usage.total_tokens
  );
}

export async function acquireLock(path: string): Promise<() => Promise<void>> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const handle = await open(path, "wx");
      await handle.writeFile(JSON.stringify({ created_at: new Date().toISOString(), pid: process.pid }));
      await handle.close();
      return async () => { await rm(path, { force: true }); };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const value = await stat(path).catch(() => undefined);
      if (value && (Date.now() - value.mtimeMs > LOCK_STALE_MS || !await lockOwnerAlive(path))) {
        await rm(path, { force: true });
        continue;
      }
      await Bun.sleep(50);
    }
  }
  throw new Error("usage index refresh lock timeout");
}

export async function lockOwnerAlive(path: string): Promise<boolean> {
  try {
    const value = JSON.parse(await readFile(path, "utf8")) as { pid?: unknown };
    const pid = Number(value.pid);
    if (!Number.isInteger(pid) || pid <= 1) return false;
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function cleanupAbandonedIndexes(indexPath: string): Promise<void> {
  const directory = dirname(indexPath);
  const prefix = `${basename(indexPath)}.tmp-`;
  for (const name of await readdir(directory)) {
    if (!name.startsWith(prefix)) continue;
    await rm(join(directory, name), { force: true });
  }
}

export async function removeSQLiteFiles(path: string): Promise<void> {
  await rm(path, { force: true });
  await removeSQLiteSidecars(path);
}

export async function removeSQLiteSidecars(path: string): Promise<void> {
  await rm(`${path}-wal`, { force: true });
  await rm(`${path}-shm`, { force: true });
}
