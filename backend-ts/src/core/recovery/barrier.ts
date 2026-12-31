import { Database } from "bun:sqlite";
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { databaseFiles, Problem } from "../backup/archive.ts";

const marker = (dir: string) => join(dir, "recovery-hold.json");
const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });
const held = () => new Problem("正在恢复核对，日常服务仍暂停。请先核实停机期间的变化和未决动作。");

export function freeze(dir: string) {
  const epoch = crypto.randomUUID(), path = marker(dir), scratch = path + "." + epoch;
  writeFileSync(scratch, JSON.stringify({ v: 1, epoch }), { mode: 0o600, flag: "wx" });
  renameSync(scratch, path);
  return epoch;
}
export function generation(dir: string): string {
  const path = marker(dir);
  if (!stat(path)?.isFile()) throw held();
  const data = JSON.parse(readFileSync(path, "utf8"));
  if (data.v !== 1 || typeof data.epoch !== "string" || !data.epoch) throw held();
  return data.epoch;
}

export function requireNormalStartup(dir: string) {
  if (stat(marker(dir))) throw held();
}
export function lift(dir: string, epoch: string) {
  if (epoch !== generation(dir)) throw held();
  unlinkSync(marker(dir));
}

const durable: Record<string, string> = {
  grants: "id,action,state,updated_at,held", inbox: "id,state,received_at,key", journal: "id,kind,at,action",
  todos: "id,state,updated_at", jobs: "id,state,started_at,ended_at", source_events: "id,event_key,analysis,unavailable",
  source_offsets: "stream_key,position_key,covered_through", matters: "id,state,rev,last_seq,decided_seq",
  deliveries: "delivery_id,rev,version,phase,attempt_id", delivery_effects: "effect_id,version,state",
  issues: "id,rev,status,job,updated_at", issue_handoffs: "key,body",
  meta: "key,value", sent: "action,chat,at", matter_sources: "native,account,forwarded",
};
const stale = () => new Problem("当前目录有备份里没有的新证据、暂停或回执，不能回退覆盖。请保留当前库，在隔离副本核对。");

function version(db: Database, schema: "main" | "saved") {
  if (!db.query(`select 1 from ${schema}.sqlite_master where type='table' and name='matter_schema'`).get()) return 0;
  const row = db.query(`select version from ${schema}.matter_schema where id=1`).get() as { version: number } | null;
  if (!row || ![1,2,3,4,5,6].includes(row.version)) throw new Problem("无法确认事项库版本，保持暂停，不能降级或覆盖");
  return row.version;
}

/** 在建表、升级和启用插件前核对版本，避免旧写端先写一半再报错。 */
export function checkVersion(path: string) {
  const db = new Database(path, { readonly: true });
  try { return version(db, "main"); } finally { db.close(); }
}

/** 只比较恢复安全需要的身份和状态。脱敏过的正文不能参与比较，旧库多出来的在途记录也不能复活。 */
export function protectEvidence(dir: string, stage: string) {
  checkVersion(join(stage, "xuanwu.db"));
  for (const relative of [...databaseFiles(dir).keys()].filter(p => p === "xuanwu.db" || p === "plugins/issues/issues.db" || p.startsWith("chats/"))) {
    const path = join(dir, relative), saved = join(stage, relative);
    let at = dir;
    for (const part of relative.split("/")) {
      at = join(at, part);
      if (stat(at)?.isSymbolicLink()) throw stale();
    }
    if (!stat(path)) continue;
    let db: Database | undefined;
    try {
      db = new Database(path, { readonly: true });
      db.query("select 1 from sqlite_master limit 1").get();
      if (!stat(saved)?.isFile()) throw stale();
      db.query("attach database ? as saved").run(saved);
      if (version(db, "main") > version(db, "saved")) throw stale();
      for (const [table, columns] of Object.entries(durable)) {
        const current = db.query("select 1 from main.sqlite_master where type='table' and name=?").get(table);
        if (!current) {
          if (db.query("select 1 from saved.sqlite_master where type='table' and name=?").get(table) &&
              db.query(`select 1 from saved.${table} limit 1`).get()) throw stale();
          continue;
        }
        if (!db.query("select 1 from saved.sqlite_master where type='table' and name=?").get(table)) {
          if (db.query(`select 1 from main.${table} limit 1`).get()) throw stale();
          continue;
        }
        // 只有两边同为旧结构才使用旧字段。position_key 已覆盖原始游标与缺页原因，不能比较脱敏后的原文。
        const absent = (column: string) => ["main", "saved"].every(schema =>
          !db!.query("select 1 from pragma_table_info(?,?) where name=?").get(table, schema, column));
        const fields = table === "grants" && absent("held") ? "id,action,state,updated_at"
          : table === "source_events" && version(db, "main") === 1 && absent("event_key")
            ? "id,kind,origin,direction,occurred_at,received_at,analysis,unavailable" : columns;
        for (const [a, b] of [["main", "saved"], ["saved", "main"]])
          if (db.query(`select ${fields} from ${a}.${table} except select ${fields} from ${b}.${table} limit 1`).get()) throw stale();
      }
    } catch (error) {
      // 已损坏的原库可以恢复，完整原目录仍由恢复命令保留。忙锁、未知版本或结构异常不能按损坏处理。
      if (!["SQLITE_NOTADB", "SQLITE_CORRUPT"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    } finally { db?.close(); }
  }
  freeze(stage);
}
