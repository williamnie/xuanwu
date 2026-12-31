import { Database } from "bun:sqlite";
import { copyFileSync, lstatSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { Store } from "../db.ts";
import { Journal } from "../journal.ts";
import type { SourceBatch, Stream } from "../matters/contracts.ts";
import { receiveChat } from "../matters/integration.ts";
import { createChangeStore, createDeliveryStore } from "../packages/delivery/store.ts";

// 不在输入目录开 SQLite 连接。即使只读打开 WAL 库，SQLite 也可能创建共享内存或更新读标记。
function fingerprint(path: string) {
  const data = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!data) return;
  if (!data.isFile()) throw Error("恢复源必须是普通文件");
  return [data.dev, data.ino, data.size, data.ctimeNs, data.mtimeNs].join("/");
}

function copyDatabases(input: string, work: string) {
  const dir = resolve(input);
  const isLive = (path: string) => (path + sep).includes(sep + ".xuanwu" + sep + "core-home" + sep);
  if (!input.trim() || isLive(dir) || !lstatSync(dir).isDirectory()) throw Error("请指定隔离副本目录");
  const root = realpathSync(dir);
  if (isLive(root)) throw Error("不读取日用库");
  const files = [[join(root, "xuanwu.db"), join(work, "xuanwu.db")]];
  const plugins = join(root, "plugins"), issues = join(plugins, "issues");
  for (const dir of [plugins, issues]) {
    const info = lstatSync(dir, { throwIfNoEntry: false });
    if (info && !info.isDirectory()) throw Error("插件目录不能是链接");
  }
  const board = join(issues, "issues.db");
  if (fingerprint(board)) files.push([board, join(work, "issues.db")]);
  const plan = files.flatMap(([src, dest]) => {
    if (!fingerprint(src) || fingerprint(src + "-journal")) throw Error("请核对离线副本是否完整");
    return ["", "-wal"].map(ext => ({ src: src + ext, dest: dest + ext, before: fingerprint(src + ext) }));
  });
  for (const item of plan) if (item.before) copyFileSync(item.src, item.dest);
  if (plan.some(item => fingerprint(item.src) !== item.before) || files.some(([src]) => fingerprint(src + "-journal")))
    throw Error("源副本正在变更，未执行升级");
  return { main: files[0][1], board: files[1]?.[1] };
}

function verify(db: Database) {
  if ((db.query("pragma quick_check").get() as { quick_check: string }).quick_check !== "ok" ||
      db.query("pragma foreign_key_check").get()) throw Error("副本完整性未通过");
}

function initialVersion(path: string) {
  const db = new Database(path, { readwrite: true });
  try {
    verify(db);
    if (!db.query("select 1 from sqlite_master where type='table' and name in ('grants','matter_schema')").get())
      throw Error("未识别到玄武副本");
    if (!db.query("select 1 from sqlite_master where name='matter_schema' and type='table'").get()) return null;
    return (db.query("select version from matter_schema where id=1").get() as { version: number } | null)?.version ?? null;
  } finally { db.close(); }
}

function inspectBoard(path?: string) {
  if (!path) return null;
  const db = new Database(path, { readwrite: true });
  try {
    verify(db);
    const ids = (...states: string[]) => db.query("select id from issues where status in (" + states.map(() => "?").join(",") +
      ") order by id").all(...states).map(row => (row as { id: number }).id);
    return { cancelled: ids("cancelled"), pending: ids("triage", "needs_user"), queued: ids("queued"), running: ids("doing") };
  } finally { db.close(); }
}

type Replay = { stream: Stream; pages: readonly SourceBatch[] };
// 外部来源只在明确指定的离线样本里回放，不创建或接收执行器、模型、真实插件的句柄。
export function inspectRecovery(input: string, replay?: Replay) {
  const work = mkdtempSync(join(tmpdir(), "xuanwu-recover-"));
  try {
    const { main, board } = copyDatabases(input, work);
    const before = initialVersion(main);
    const store = new Store(main);
    try {
      createDeliveryStore(store);
      createChangeStore(store);
      const current = () => Number(store.get("select count(*) n from source_events")!.n);
      const start = current();
      if (replay) {
        const { source, accountKey, objectKey } = replay.stream;
        for (const page of replay.pages) {
          if (page.source !== source || page.accountKey !== accountKey || page.objectKey !== objectKey ||
              page.messages.some(item => item.chatKey !== objectKey)) throw Error("恢复样本的账号或来源不一致");
          receiveChat(store, page);
        }
      }
      verify(store.sqlite);
      return summary(store, { before, after: store.get("select version from matter_schema where id=1")!.version },
        current() - start, inspectBoard(board));
    } finally { store.close(); }
  } finally { rmSync(work, { recursive: true, force: true }); }
}

function summary(store: Store, schema: { before: number | null; after: number }, newEvents: number,
  board: ReturnType<typeof inspectBoard>) {
  const count = (sql: string) => Number(store.get(sql)!.n);
  const ids = (sql: string) => store.all<{ id: number }>(sql).map(row => row.id);
  const now = Date.now();
  const journal = new Journal(store, { now: () => now });
  const grants = store.all<{ id: number; state: string; latest_at?: number | null }>("select * from grants where kind in ('once','later') order by id");
  const pending = grants.filter(g => ["card","waiting","agreed","counting"].includes(g.state));
  const expired = pending.filter(g => g.latest_at != null && g.latest_at <= now).map(g => g.id);
  const effects = store.get("select 1 from sqlite_master where type='table' and name='delivery_effects'");
  return {
    mode: "read-only", schema, newEvents, board,
    pendingMail: count("select count(*) n from inbox where state!='done'"),
    sourceGaps: count("select count(*) n from source_offsets where gap is not null or covered_through is null"),
    pendingEvents: count("select count(*) n from source_events where analysis='pending'"),
    pausedMatters: count("select count(*) n from matters where state='paused'"),
    unknownEffects: effects ? count("select count(*) n from delivery_effects where state in ('dispatching','verifying','unclear')") : 0,
    unknownActions: grants.filter(g => ["started","unclear"].includes(g.state)
      && !["done","failed"].includes(journal.outcome(g.id) ?? "")).map(g => g.id),
    pendingApproval: pending.filter(g => g.latest_at == null || g.latest_at > now).map(g => g.id),
    expired,
    pausedJobs: ids(`select j.id from jobs j left join todos t on t.id=j.todo where t.state='stopped'
      or (select status from journal where kind='mark' and text='business-hold:J'||j.id order by id desc limit 1)!='released' order by j.id`),
    outstandingJobs: ids("select id from jobs where state in ('running','deferred') order by id"),
    accepted: ids("select job_id id from deliveries where phase in ('ready','accepted') order by job_id"),
    next: "仅在临时副本完成核对。暂停、取消和待放行保持原状。先核对在途回执、撤销和来源缺口，不要按旧批准补发。",
  };
}
