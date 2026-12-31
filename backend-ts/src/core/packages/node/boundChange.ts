import { Database } from "bun:sqlite";
import { chmodSync } from "node:fs";
import { redactSensitiveText } from "../../../util/redact.ts";
import { factsKey } from "../delivery/changeEvidence.ts";
import { testCommand } from "../delivery/changeChecks.ts";
import type { ChangeFacts, ChangeObservation } from "../delivery/changeTypes.ts";
import type { ReviewLink } from "../delivery/reviewTypes.ts";
import { subjectVersion } from "../../subjects.ts";
import { Refused } from "../../turn.ts";
import { trimmed } from "../codeReport.ts";
import type { Log } from "../../package.ts";
import type { ChangeReceipt, ChangeReport, ChangeStart } from "./deliveryChangeWire.ts";

type Running = { stop(): Promise<number | string>; /** 这台要关了，下次开机接着干，别当成停了。 */ pause?(): void };
interface Options {
  path: string; now(): number;
  /** 带着 beforeKey 的逐个文件比，不带的只看是哪个仓库、停在哪个提交。 */
  inspect(start: ChangeStart, log: Log): Promise<ChangeFacts>;
  originalIdle?(start: ChangeStart): Promise<boolean>;
  launch: Work;
  /** 这台重启过，回到原来那段对话接着干。接不上就不返回。 */
  resume?(...given: Parameters<Work>): Running | undefined;
}
type Work = (input: ChangeStart, before: ChangeFacts, observe: (fact: ChangeObservation) => void, finish: (ok: boolean, text: string) => void, log: Log) => Running;
/** 重启以后靠它接着干：当初的交代、开工前的样子、已经看到的。 */
interface Kept { input: ChangeStart; before: ChangeFacts; report: ChangeReport }
/** 收到以后这么久还没开起来就不开了。只看这台自己的钟，不拿中枢的钟比。 */
const OPENING = 45_000;
interface Saved { binding: string; start_key: string | null; root: string | null; stop_requested: number; receipt: string; kept: string | null }
const keyOf = (link: ReviewLink) => subjectVersion([link.nodeId, link.deliveryId, link.rev, link.attemptId, link.jobRef]);
const cleaned = (value: string) => redactSensitiveText(value).replace(/\u0000/g, "");
const clipped = (value: string, limit: number) => cleaned(value).slice(0, limit);

/** 节点把本次受管修改独立记账，通用派工的重送路径碰不到这里。 */
export function openBoundChanges(options: Options) {
  const running = new Map<string, Running>(), starting = new Set<string>(), checks = new Map<string, ReturnType<typeof setTimeout>>();
  let closed = false, sqlite: Database | undefined;
  const db = () => {
    if (closed) throw new Error("执行机已经关闭");
    if (!sqlite) {
      sqlite = new Database(options.path, { create: true });
      chmodSync(options.path, 0o600);
      sqlite.run("pragma journal_mode=wal");
      sqlite.run("pragma synchronous=full");
      sqlite.run(`create table if not exists change_receipts (
        attempt text primary key, binding text not null, start_key text, root text unique, stop_requested integer not null default 0, receipt text not null, kept text
      )`);
      if (!sqlite.query("select 1 from pragma_table_info('change_receipts') where name='kept'").get()) sqlite.run("alter table change_receipts add column kept text");
    }
    return sqlite;
  };
  const get = (link: ReviewLink) => db().query("select * from change_receipts where attempt=?").get(link.attemptId) as Saved | null;
  const receipt = (link: ReviewLink, state: Exclude<ChangeReceipt["state"], "done">, reason?: string): ChangeReceipt =>
    ({ link, state, observedAt: options.now(), ...(reason ? { reason: clipped(reason, 500) } : {}) });
  function status(link: ReviewLink, log: Log = () => undefined): ChangeReceipt {
    const row = get(link);
    if (!row || row.binding !== keyOf(link)) return receipt(link, "unknown");
    const known = JSON.parse(row.receipt) as ChangeReceipt;
    if (known.state !== "running" || running.has(link.attemptId) || starting.has(link.attemptId)) return known;
    // 中枢还在问，说明这件还要。重启前没停过的，接着干。
    return !row.stop_requested && row.kept && carryOn(JSON.parse(row.kept) as Kept, log) ? known : receipt(link, "unknown", "这台重启过，接不上原来的会话，不知道它停了没有");
  }
  const save = (next: ChangeReceipt, release: boolean) => {
    const { link } = next;
    db().query("update change_receipts set receipt=?1,root=case when ?2 then null else root end,kept=case when ?2 then null else kept end where attempt=?3 and binding=?4")
      .run(JSON.stringify(next), Number(release), link.attemptId, keyOf(link));
  };
  const unwatch = (id: string) => { clearTimeout(checks.get(id)); checks.delete(id); };
  const originalIdle = async (ask: ChangeStart) => !ask.originalSession || (await options.originalIdle?.(ask).catch(() => false)) === true;
  function watchOriginal(input: ChangeStart) {
    if (!input.originalSession || closed || !running.has(input.link.attemptId)) return;
    const timer = setTimeout(async () => {
      if (await originalIdle(input)) watchOriginal(input);
      else if (!closed) await stop(input.link);
    }, 2500);
    timer.unref?.();
    checks.set(input.link.attemptId, timer);
  }
  const keep = (kept: Kept) => { if (!closed) db().query("update change_receipts set kept=? where attempt=? and root is not null").run(JSON.stringify(kept), kept.input.link.attemptId); };
  /** 把活交给编辑器，看它做了什么，做完记下来。 */
  function work<T extends Running | undefined>(how: (...given: Parameters<Work>) => T, kept: Kept, log: Log): T {
    const { input, before, report } = kept, { link } = input, pending: Promise<void>[] = [];
    const seen = (fact: ChangeObservation) => {
      if (fact.agent) report.agent = fact.agent;
      if (fact.thread) report.thread = clipped(fact.thread, 240);
      const command = fact.ran && report.evidence.length < 100 ? clipped(fact.ran.command, 1200).trim() : "";
      if (fact.ran && command) {
        const { code } = fact.ran, evidence: ChangeReport["evidence"][number] = { command, code };
        report.evidence.push(evidence);
        // 老中枢还要拿它对“测完以后有没有再改”。
        if (input.beforeKey && code !== null && testCommand(command)) pending.push(options.inspect(input, log).then(now => { evidence.observedKey = factsKey(now); keep(kept); }).catch(() => undefined));
      }
      keep(kept);
    };
    const ended = (ok: boolean, said: string) => {
      void Promise.all(pending).then(() => {
        if (closed) return;
        const row = get(link);
        if (row && !row.stop_requested) save({ ...report, ok, said: trimmed(cleaned(said)), observedAt: options.now() }, true);
        running.delete(link.attemptId);
        unwatch(link.attemptId);
      });
    };
    const active = how(input, before, seen, ended, log);
    if (active) { running.set(link.attemptId, active); watchOriginal(input); }
    return active;
  }
  function carryOn(kept: Kept, log: Log): boolean {
    try { return !!options.resume && !!work(options.resume, kept, log); } catch { return false; }
  }
  async function start(input: ChangeStart, connected: () => boolean, log: Log) {
    const { link } = input, startKey = subjectVersion(input), at = options.now();
    const before = get(link);
    if (before) {
      if (before.binding !== keyOf(link) || before.start_key && before.start_key !== startKey) return receipt(link, "unknown", "原派工的编号或参数变了");
      return status(link, log);
    }
    const allowed = () => !closed && connected() && options.now() < at + OPENING;
    const fail = (why: string) => receipt(link, "notStarted", why);
    const initial = allowed() ? receipt(link, "running") : fail("原连接已断");
    const reserved = db().query("insert or ignore into change_receipts (attempt,binding,start_key,receipt) values (?,?,?,?)")
      .run(link.attemptId, keyOf(link), startKey, JSON.stringify(initial)).changes;
    if (!reserved) return status(link);
    if (initial.state !== "running") return initial;
    starting.add(link.attemptId);
    try {
      let facts: ChangeFacts;
      try { facts = await options.inspect(input, log); }
      catch { if (!closed) save(fail("开工前没有核实到同一工作区"), true); return closed ? receipt(link, "unknown") : status(link); }
      const idle = await originalIdle(input);
      if (closed) return receipt(link, "unknown");
      const live = get(link);
      if (!live || live.stop_requested) return status(link);
      if (!allowed() || !idle || input.beforeKey && factsKey(facts) !== input.beforeKey) {
        save(fail("开工前目录或版本已经变了"), true);
        return status(link);
      }
      const claimed = db().query("update or ignore change_receipts set root=? where attempt=? and binding=? and stop_requested=0")
        .run(facts.root, link.attemptId, keyOf(link)).changes;
      if (!claimed) {
        save(fail("这个目录还有一件受管修改没核清"), true);
        return status(link);
      }
      const kept: Kept = { input, before: facts, report: { link, state: "done", observedAt: at, ok: false, said: "", evidence: [] } };
      keep(kept);
      try { work(options.launch, kept, log); }
      catch (error) {
        if (error instanceof Refused) save(fail(error.message), true);
        else save(receipt(link, "unknown", "执行器启动回报不明，先保留现场"), false);
      }
      return status(link);
    } finally { starting.delete(link.attemptId); }
  }
  async function stop(link: ReviewLink): Promise<ChangeReceipt> {
    const row = get(link);
    if (!row) {
      const stopped = receipt(link, "stopped", "执行机已记下停止，迟到的开工请求作废");
      db().query("insert or ignore into change_receipts (attempt,binding,stop_requested,receipt) values (?,?,1,?)").run(link.attemptId, keyOf(link), JSON.stringify(stopped));
      return status(link);
    }
    if (row.binding !== keyOf(link)) return receipt(link, "unknown");
    unwatch(link.attemptId);
    const before = JSON.parse(row.receipt) as ChangeReceipt; // 不走 status，那边会接着干
    if (["done", "notStarted", "stopped"].includes(before.state)) return before;
    db().query("update change_receipts set stop_requested=1 where attempt=?").run(link.attemptId);
    const active = running.get(link.attemptId);
    if (!active || await active.stop().catch(() => -1) === 0) {
      running.delete(link.attemptId);
      // 占着目录却没有在跑的，是这台重启过。主人说停就让出来，不然这个项目再也派不了活。
      const stopped = receipt(link, "stopped", !active && row.root ? "那台重启过，看不到原来的进程，再派之前先看一眼那个目录还有没有在改" : "确认停下，现场保留");
      if (!closed) save(stopped, true);
      return stopped;
    }
    const uncertain = receipt(link, "unknown", "还没确认原进程已经停下");
    if (!closed) save(uncertain, false);
    return uncertain;
  }
  // 暂停可能比开工包先到。此处只拦尚未交给执行器的工作，运行中的绝不调用 stop。
  function holdOpening(link: ReviewLink) {
    const row = get(link);
    if (row && (row.binding !== keyOf(link) || row.root || !starting.has(link.attemptId))) return;
    const result = receipt(link, "notStarted", "已要求暂停，未开工");
    if (row) {
      db().query("update change_receipts set stop_requested=1,receipt=? where attempt=? and root is null")
        .run(JSON.stringify(result), link.attemptId);
    } else {
      db().query("insert or ignore into change_receipts (attempt,binding,stop_requested,receipt) values (?,?,1,?)")
        .run(link.attemptId, keyOf(link), JSON.stringify(result));
    }
  }
  // 业务暂停后只读原回执。不同于 status，失联重连不能借一次查询恢复执行。
  function pausedStatus(link: ReviewLink): ChangeReceipt {
    const row = get(link);
    if (!row || row.binding !== keyOf(link)) return receipt(link, "unknown");
    const known = JSON.parse(row.receipt) as ChangeReceipt;
    return known.state !== "running" || running.has(link.attemptId) || starting.has(link.attemptId)
      ? known : receipt(link, "unknown", "重连后未确认原执行者状态，未自动恢复");
  }
  return { start, stop, status, holdOpening, pausedStatus, close: () => {
    closed = true;
    for (const id of checks.keys()) unwatch(id);
    for (const active of running.values()) if (active.pause) active.pause(); else void active.stop().catch(() => undefined);
    running.clear();
    sqlite?.close();
  } };
}
