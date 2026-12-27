import { Database } from "bun:sqlite";
import { chmodSync } from "node:fs";
import { redactSensitiveText } from "../../../util/redact.ts";
import { factsKey } from "../delivery/changeEvidence.ts";
import { testCommand } from "../delivery/changeChecks.ts";
import type { ChangeFacts, ChangeObservation } from "../delivery/changeTypes.ts";
import type { ReviewLink } from "../delivery/reviewTypes.ts";
import { subjectVersion } from "../../subjects.ts";
import { Refused } from "../../turn.ts";
import type { Log } from "../../package.ts";
import type { ChangeReceipt, ChangeReport, ChangeStart } from "./deliveryChangeWire.ts";

type Running = { stop(): Promise<number | string> };
interface Options {
  path: string; now(): number;
  inspect(start: ChangeStart, log: Log): Promise<ChangeFacts>;
  originalIdle?(start: ChangeStart): Promise<boolean>;
  launch(input: ChangeStart, before: ChangeFacts, observe: (fact: ChangeObservation) => void, finish: (ok: boolean, text: string) => void, log: Log): Running;
}
interface Saved { binding: string; start_key: string | null; root: string | null; stop_requested: number; receipt: string }
const keyOf = (link: ReviewLink) => subjectVersion([link.nodeId, link.deliveryId, link.rev, link.attemptId, link.jobRef]);
const clipped = (value: string, limit: number) => redactSensitiveText(value).replace(/\u0000/g, "").slice(0, limit);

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
        attempt text primary key, binding text not null, start_key text, root text unique, stop_requested integer not null default 0, receipt text not null
      )`);
    }
    return sqlite;
  };
  const get = (link: ReviewLink) => db().query("select * from change_receipts where attempt=?").get(link.attemptId) as Saved | null;
  const receipt = (link: ReviewLink, state: Exclude<ChangeReceipt["state"], "done">, reason?: string): ChangeReceipt =>
    ({ link, state, observedAt: options.now(), ...(reason ? { reason: clipped(reason, 500) } : {}) });
  function status(link: ReviewLink): ChangeReceipt {
    const row = get(link);
    if (!row || row.binding !== keyOf(link)) return receipt(link, "unknown");
    const known = JSON.parse(row.receipt) as ChangeReceipt;
    return known.state === "running" && !running.has(link.attemptId) && !starting.has(link.attemptId)
      ? receipt(link, "unknown", "原进程的状态没有核清") : known;
  }
  const save = (next: ChangeReceipt, release: boolean) => {
    const { link } = next;
    db().query("update change_receipts set receipt=?,root=case when ? then null else root end where attempt=? and binding=?")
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
  async function start(input: ChangeStart, connected: () => boolean, log: Log) {
    const { link } = input, startKey = subjectVersion(input), at = options.now();
    const before = get(link);
    if (before) {
      if (before.binding !== keyOf(link) || before.start_key && before.start_key !== startKey) return receipt(link, "unknown", "原派工的编号或参数变了");
      return status(link);
    }
    const allowed = () => !closed && connected() && options.now() < input.expiresAt;
    const fail = (why: string) => receipt(link, "notStarted", why);
    const initial = allowed() && input.expiresAt <= at + 60_000 ? receipt(link, "running") : fail("派工已过期或原连接已断");
    const reserved = db().query("insert or ignore into change_receipts values (?,?,?,null,0,?)")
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
      if (!allowed() || !idle || factsKey(facts) !== input.beforeKey) {
        save(fail("开工前目录或版本已经变了"), true);
        return status(link);
      }
      const claimed = db().query("update or ignore change_receipts set root=? where attempt=? and binding=? and stop_requested=0")
        .run(facts.root, link.attemptId, keyOf(link)).changes;
      if (!claimed) {
        save(fail("这个目录还有一件受管修改没核清"), true);
        return status(link);
      }
      const report: ChangeReport = { link, state: "done", observedAt: at, ok: false, said: "", evidence: [] };
      const pending: Promise<void>[] = [];
      const seen = (fact: ChangeObservation) => {
        if (fact.agent) report.agent = fact.agent;
        if (fact.thread) report.thread = clipped(fact.thread, 240);
        if (!fact.ran || report.evidence.length >= 100) return;
        const command = clipped(fact.ran.command, 1200).trim(), { code } = fact.ran;
        if (!command) return;
        const evidence: ChangeReport["evidence"][number] = { command, code };
        report.evidence.push(evidence);
        if (code !== null && testCommand(command)) pending.push(options.inspect(input, log).then(now => { evidence.observedKey = factsKey(now); }).catch(() => undefined));
      };
      const ended = (ok: boolean, said: string) => {
        void Promise.all(pending).then(() => {
          if (closed) return;
          const row = get(link);
          if (row && !row.stop_requested) save({ ...report, ok, said: clipped(said, 4000), observedAt: options.now() }, true);
          running.delete(link.attemptId);
          unwatch(link.attemptId);
        });
      };
      try {
        running.set(link.attemptId, options.launch(input, facts, seen, ended, log));
        watchOriginal(input);
      }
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
      db().query("insert or ignore into change_receipts values (?,?,null,null,1,?)").run(link.attemptId, keyOf(link), JSON.stringify(stopped));
      return status(link);
    }
    if (row.binding !== keyOf(link)) return receipt(link, "unknown");
    unwatch(link.attemptId);
    const before = status(link);
    if (["done", "notStarted", "stopped"].includes(before.state)) return before;
    db().query("update change_receipts set stop_requested=1 where attempt=?").run(link.attemptId);
    const active = running.get(link.attemptId);
    if (!active && !row.root || active && await active.stop().catch(() => -1) === 0) {
      running.delete(link.attemptId);
      const stopped = receipt(link, "stopped", "确认停下，现场保留");
      if (!closed) save(stopped, true);
      return stopped;
    }
    const uncertain = receipt(link, "unknown", "还没确认原进程已经停下");
    if (!closed) save(uncertain, false);
    return uncertain;
  }
  return { start, stop, status, close: () => {
    closed = true;
    for (const id of checks.keys()) unwatch(id);
    for (const active of running.values()) void active.stop().catch(() => undefined);
    running.clear();
    sqlite?.close();
  } };
}
