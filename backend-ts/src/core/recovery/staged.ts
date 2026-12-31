import { Database } from "bun:sqlite";
import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { lockHome, type Location, Problem } from "../backup/archive.ts";
import { exclusive, Store } from "../db.ts";
import { Gate } from "../gate.ts";
import { banOf, changedReply, printOf, type Cause, type Pending } from "../gateRows.ts";
import { Inbox } from "../inbox.ts";
import { Journal } from "../journal.ts";
import { levelOf, type Action } from "../package.ts";
import type { SourceBatch, Stream } from "../matters/contracts.ts";
import { receiveChat } from "../matters/integration.ts";
import { readSourceOffset } from "../matters/store.ts";
import { upgrade } from "./upgrade.ts";
import { checkVersion, freeze, generation, lift } from "./barrier.ts";

export { requireNormalStartup } from "./barrier.ts";
type Scope = { stream: Stream; expires: number };
type Release = Scope & { epoch: string; mode: "managed" | "outbound"; grant: number; action: string; reviewedThrough: number };
export type RecoveryPlan = { mode: "freeze" } | { mode: "resume" | "upgrade" | "reconcile"; epoch: string; expires: number }
  | (Scope & { mode: "receive"; pages: SourceBatch[] }) | Release;
/** 执行器由宿主在能力协商后提供，不能从恢复文件传入命令或自行选择一个旧节点。 */
export type RecoveryAdapter = { stream: Stream; version: number; action: Action; attemptReceipts: boolean };
const same = (a: Stream, b: Stream) => a.source === b.source && a.accountKey === b.accountKey && a.objectKey === b.objectKey;
const refused = () => new Problem("恢复范围、原授权或证据不完整，仍保持暂停");
const table = (db: Store, name: string) => db.get("select 1 from sqlite_master where type='table' and name=?", name);

function receive(db: Store, plan: Scope & { pages: SourceBatch[] }) {
  return db.tx(() => {
    const count = () => Number(db.get("select count(*) n from source_events")!.n), before = count();
    if (!Array.isArray(plan.pages) || !plan.pages.length) throw refused();
    for (const page of plan.pages) {
      if (page.v !== 1 || !same(page, plan.stream) || !same(page.next, plan.stream) ||
          page.messages.some(m => m.chatKey !== plan.stream.objectKey) || plan.expires <= Date.now()) throw refused();
      receiveChat(db, page);
    }
    const offset = readSourceOffset(db, plan.stream);
    return { mode: "receive", newEvents: count() - before, gap: !!offset?.gap || offset?.coveredThrough == null,
      reviewedThrough: watermark(db, plan.stream) };
  });
}
const watermark = (db: Store, stream: Stream) => db.get(`select max(id) n from source_events where source=?
  and account_key=? and chat_key=?`, stream.source, stream.accountKey, stream.objectKey)?.n;

function eligible(db: Store, row: Pending, plan: Release, adapter: RecoveryAdapter) {
  const { action, stream } = adapter, at = Date.now();
  if (adapter.version !== 1 || adapter.attemptReceipts !== true || !same(stream, plan.stream) ||
      row.id !== plan.grant || row.action !== plan.action || action.name !== row.action || row.kind !== "once" ||
      row.state !== "counting" || row.held || row.asked !== "yes" || row.due_at === null || row.due_at > at ||
      !row.latest_at || row.latest_at <= at || plan.expires <= at || row.root != null) return false;
  const args = JSON.parse(row.args), cause = JSON.parse(row.cause) as Cause;
  const level = levelOf(action, args);
  if (level !== (plan.mode === "managed" ? "change" : "send") || action.refuse?.(args) || row.print !== printOf(row.action, args) ||
      cause.approved !== true || !Array.isArray(cause.mails) || cause.mails.length !== 1 || cause.job || args.continue ||
      banOf(db, action, args) || changedReply(db, action, row.spec)) return false;
  const offset = readSourceOffset(db, stream);
  if (!offset || offset.gap || offset.coveredThrough == null || !Number.isSafeInteger(plan.reviewedThrough) ||
      watermark(db, stream) !== plan.reviewedThrough) return false;
  const origin = db.all(`select source,account_key accountKey,chat_key objectKey,unavailable from source_events s
    join source_inbox i on i.source_id=s.id where i.inbox_id=?`, cause.mails[0]);
  if (origin.length !== 1 || origin[0].unavailable || !same(origin[0] as Stream, stream)) return false;
  if (row.todo !== null && db.get("select state from todos where id=?", row.todo)?.state !== "open") return false;
  return !db.get("select 1 from journal where action=? and kind in ('start','receipt','unclear')", row.id)
    && !db.get("select 1 from grants where print=? and state in ('started','unclear','done') and id!=?", row.print, row.id)
    && !db.get(`select 1 from matter_links l join matters m on m.id=l.matter_id where l.entity_type='grant'
      and l.entity_id=? and (l.to_rev is not null or l.from_rev!=m.rev or m.state!='open')`, String(row.id));
}

/** 不构造 Core、模型、插件监听器和调度器。只把一个动作交给原 Gate，发前异步核对返回时仍须过同一关。 */
async function release(store: Store, plan: Release, adapter: RecoveryAdapter) {
  const row = store.get<Pending>("select * from grants where id=?", plan.grant);
  if (!row || !eligible(store, row, plan, adapter)) throw refused();
  const clock = { now: Date.now }, journal = new Journal(store, clock), inbox = new Inbox(store, clock);
  const gate = new Gate({ store, clock, journal, inbox, actions: new Map([[adapter.action.name, adapter.action]]),
    recoveryAllows: one => eligible(store, one, plan, adapter), currentTurn: () => undefined,
    dead: () => false, show: () => false, changed() {}, announce() {},
    carryOn: () => { throw refused(); } });
  gate.tick();
  while (gate.inflight.size) await Promise.all(gate.inflight);
  const state = gate.row(plan.grant).state;
  if (!["done", "failed", "unclear"].includes(state)) throw refused();
  return { mode: plan.mode, grant: plan.grant, state };
}

/** 复用原动作号和只追加流水。只校正已有回执、已失效许可，不把“没查到”转成失败。 */
function reconcile(db: Store) {
  const now = Date.now(), journal = new Journal(db, { now: () => now });
  return db.tx(() => {
    const unknown: number[] = [];
    let recovered = 0;
    for (const row of db.all("select id,state from grants where state in ('started','unclear') order by id")) {
      const outcome = journal.outcome(row.id);
      if (outcome === "done" || outcome === "failed") {
        recovered += db.run("update grants set state=?,updated_at=? where id=? and state=?", outcome, now, row.id, row.state);
      } else {
        unknown.push(row.id);
        if (row.state === "started")
          db.run("update grants set state='unclear',updated_at=? where id=? and state='started'", now, row.id);
      }
    }
    const expired = db.run(`update grants set state='late',updated_at=? where latest_at<=? and kind in ('once','later')
      and state in ('card','waiting','counting','agreed')`, now, now);
    return { mode: "reconcile", recovered, expired, unknown };
  });
}

function ready(db: Store, dir: string) {
  if (db.get("select 1 from grants where state in ('started','unclear','waiting','counting','agreed')") ||
      db.get("select 1 from jobs where state in ('running','deferred')") ||
      db.get("select 1 from source_offsets where gap is not null or covered_through is null") ||
      table(db, "deliveries") && db.get("select 1 from deliveries where phase not in ('accepted','blocked','manual','delivered','done','stopped','failed')") ||
      table(db, "delivery_effects") && db.get("select 1 from delivery_effects where state in ('planned','authorized','dispatching','verifying','unclear')"))
    throw new Problem("仍有旧授权、来源缺口或未核实回执，不能恢复日常执行");
  const file = join(dir, "plugins/issues/issues.db");
  if (lstatSync(file, { throwIfNoEntry: false })) {
    const board = new Database(file, { readonly: true });
    try {
      if (board.query("select 1 from issues where status in ('doing','queued')").get()) throw refused();
    } finally { board.close(); }
  }
}

export async function runStage(where: Location, plan: RecoveryPlan, adapter?: RecoveryAdapter) {
  const { dir } = where, path = join(dir, "xuanwu.db");
  if (!lstatSync(dir).isDirectory() || !lstatSync(path).isFile() || lstatSync(path + ".lock", { throwIfNoEntry: false })?.isSymbolicLink()) throw refused();
  const guard = lockHome(where);
  try {
    if (plan.mode === "freeze") {
      const lock = exclusive(path + ".lock");
      try { return { mode: "frozen", epoch: freeze(dir) }; } finally { lock.close(); }
    }
    const epoch = generation(dir);
    if (!Number.isSafeInteger(plan.expires) || plan.expires <= Date.now()) throw refused();
    const version = checkVersion(path);
    if (plan.mode === "upgrade") {
      if (plan.epoch !== epoch || version >= 6) throw refused();
      return upgrade(dir, version, plan.expires);
    }
    if (version !== 6) throw refused();
    const db = new Store(path);
    try {
      if (plan.mode === "reconcile" && plan.epoch === epoch) return reconcile(db);
      if (plan.mode === "resume") {
        if (plan.epoch !== epoch) throw refused();
        ready(db, dir);
        if (Date.now() >= plan.expires) throw refused();
        lift(dir, epoch);
        return { mode: "ready" };
      }
      if (!("stream" in plan) || ![plan.stream.source, plan.stream.accountKey, plan.stream.objectKey].every(v => typeof v === "string" && v.trim())) throw refused();
      if (plan.mode === "receive") return receive(db, plan);
      if (!["managed","outbound"].includes(plan.mode) || !adapter || plan.epoch !== epoch) throw refused();
      return await release(db, plan, adapter);
    } finally { db.close(); }
  } finally { guard.close(); }
}

export async function applyPlan(dir: string, file: string) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 8 * 1024 * 1024 || stat.mode & 0o077 ||
      process.getuid && stat.uid !== process.getuid()) throw refused();
  const plan = JSON.parse(readFileSync(file, "utf8")) as RecoveryPlan;
  return runStage({ home: homedir(), dir: resolve(dir) }, plan);
}
