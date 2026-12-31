import type { Row, Store } from "./db.ts";
import type { Mail } from "./inbox.ts";
import type { Action } from "./package.ts";
import { atHour, type Clock, DAY, dayKey, hm, parseTime, stamp } from "./clock.ts";
import type { Journal } from "./journal.ts";

/** 出了卡以后给 agent 的回音：说清楚了主人才看得到。 */
export const SEEN = "卡已经在他眼前了，不用再另外问他。", UNSAID = "你还没跟主人说是什么事，用 tell_owner 说清楚，他才看得到按钮。";

/** 关口记的账长什么样，和比对参数用的几个小工具。 */
export interface Pending extends Row {
  id: number; kind: string; action: string; args: string; print: string; state: string; cause: string; todo: number | null;
  spec: string; root: number | null; asked: string | null; shown_at: number | null; due_at: number | null; latest_at: number | null; held: number; note: string; created_at: number;
}
/** 记在动作上的起因：是哪几封信引起的、算不算主人交代的。 */
export const isDispatch = (name: string) => name === "job_code" || name === "move_issue";
export interface Cause { /** 旧审批没有这项，不能据此直接发布。 */ dispatch?: "local" | "release"; turn: number; from: string; name: string; byOwner: boolean; mails: number[]; words: string; confirmedBy?: number; requestTurn?: number; approved?: boolean; job?: string; /** 主人在哪个页面上亲手做的。 */ hand?: string; deviceId?: string; approvedDevice?: string; /** 放行后的新一轮露面时间戳。 */ releasedAt?: number }

export interface SubmitOptions {
  todo?: number; runAt?: number; condition?: string;
  /** 不管表上怎么写都要主人点，写明为什么。 */
  ask?: string;
  reply?: { mail: number; version: string };
}

/** 群里最后一个 @ 主人的不一定是这次的请求人，拉完新消息再对照原请求。 */
export function changedReply(store: Store, action: Action, spec: string) {
  const { reply } = JSON.parse(spec) as SubmitOptions;
  if (!reply) return;
  const origin = store.get<Mail>("select * from inbox where id=? and who='other'", reply.mail);
  if (!origin || action.replyContext?.(origin)?.version !== reply.version) return "原请求的对话有变化，请核对后再决定";
}

/** 既认最先交代的那封信，也认后来放行它的答复。避免同一答复先放行、又重交。 */
export function sameRequest(row: Pending, turn: number, mails: number[], repeats: boolean) {
  if (["void", "late", "failed", "agreed"].includes(row.state)) return false;
  const cause = JSON.parse(row.cause) as Cause;
  if (cause.turn === turn) return !repeats || row.state === "card";
  return mails.some(id => cause.confirmedBy === id || cause.mails.includes(id));
}

export function describePending(row: Pending, text: string, now: number, confirmEach = false): string {
  const clock = (at: number) => new Date(at).toLocaleTimeString("sv");
  const plan = JSON.parse(row.spec) as { runAt?: number; condition?: string };
  const left = row.due_at === null ? 0 : Math.max(0, Math.ceil((row.due_at - now) / 1000));
  const state: Record<string, string> = {
    card: confirmEach ? "出了卡，等主人逐条点确认" : "出了卡，等主人点；他要是在对话里说了同意，你就用同样的参数再交一次", started: "在做了，还没有回执", done: row.action === "job_code" ? "已登记，执行结果看任务回信" : "做成了", failed: "没做成", unclear: "动手了，结果不清楚", void: `取消了（${row.note}）`, late: "过了时间，没有做", agreed: "主人点了同意，等着重新看一眼再做",
    waiting: `先定好的，${plan.runAt === undefined ? `等“${plan.condition}”成立后，你用同样的参数再交一次就会做` : `${stamp(plan.runAt)} 自动做`}，之前都能取消`,
    counting: row.held ? `按住了，没有做：${row.shown_at ? `${clock(row.shown_at)} 刚在主人眼前开始倒数，` : ""}没数完主人就说了话。他还要做才放行（release_action），最晚 ${hm(row.latest_at!)} 前` : left ? `倒数中，${left} 秒后开始，可以取消` : "马上开始",
  };
  return `A${row.id} ${text}：${state[row.state] ?? row.state}`;
}

/** 那句话前面的几句：主人的看主人这段对话，别人的看他发来的。 */
export function wordsBefore(store: Store, row: Pending): string {
  const cause = JSON.parse(row.cause) as Cause, first = Math.min(...cause.mails);
  const rows = cause.from === "owner"
    ? store.all("select how, text, at from conversation where held=0 and how in ('owner','reply','proactive') and at<=? order by at desc, id desc limit 7", row.created_at).filter(line => !cause.words.includes(line.text)).map(line => ({ who: line.how === "owner" ? "主人" : "玄武", text: line.text, at: line.at }))
    : store.all("select name, body, said_at from inbox where who in ('other','ai') and sender=(select sender from inbox where id=?) and id<? order by id desc limit 5", first, first).map(line => ({ who: line.name, text: line.body, at: line.said_at }));
  return rows.reverse().map(line => `${stamp(line.at)} ${line.who}：${line.text.slice(0, 300)}`).join("\n");
}

/** 长期授权写明的字段。少一项就不能生效。 */
export interface GrantSpec {
  /** 谁能触发：程序核实过的名字；定时的写“闹钟”。 */
  who: string[];
  /** 由程序按来信绑定，与 who 一一对应。旧授权没有这一项。 */
  accounts?: string[];
  action: string;
  /** 动作的每个参数各写一个样子，* 代表任意一段。 */
  args: Record<string, string>;
  amount_max?: number;
  amount_total?: number;
  times: number;
  period: "day" | "week" | "month";
  until: string;
  why: string;
}
/** 倒计时重新摆出来再数，卡换一个新版本：手机和桌宠要再报一次看见了，旧的回报晚到也接不上。 */
export function again(row: Pending, now: number) {
  const cause = JSON.parse(row.cause) as Cause;
  return { shown_at: null, due_at: null, cause: JSON.stringify({ ...cause, releasedAt: Math.max(now, (cause.releasedAt ?? row.created_at) + 1) }) };
}
export const amountOf = (action: Action, args: Record<string, unknown>) => action.amount ? Number(args[action.amount]) : undefined;
export const plain = (text: string) => text.replace(/[\s“”"'‘’「」『』`]/g, "").replace(/[。.!！~]+$/, "");

export const fits = (pattern: string, value: unknown, any = ".*") => new RegExp(`^${pattern.split("*").map(part => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(any)}$`, "s").test(String(value ?? ""));
/** 命令里 * 只代表一段普通的参数，接不上另一条命令。 */
export const ONE_COMMAND = "[^;|&<>`$()\\n\\r]*";
type Patterns = Record<string, string>;
/** 授权用的：每个参数都合上才算，命令里的 * 接不上另一条命令。 */
export const fitsAll = (action: Action, patterns: Patterns, args: Record<string, unknown>): boolean =>
  Object.entries(patterns).every(([key, pattern]) => fits(pattern, args[key], action.strict?.includes(key) ? ONE_COMMAND : undefined));
/** 禁止项用的，往宽了算：* 代表任意一段；命令前后接了别的，拆开的每一条也都比。 */
const banned = (action: Action, patterns: Patterns, args: Record<string, unknown>): boolean =>
  Object.entries(patterns).every(([key, pattern]) => [args[key], ...(action.strict?.includes(key) ? String(args[key] ?? "").split(/[;|&`(){}\n\r]+/).map(one => one.trim()) : [])].some(one => fits(pattern, one)));
export const banOf = (store: Store, action: Action, args: Record<string, unknown>): Pending | undefined =>
  store.all<Pending>("select * from grants where kind='ban' and state='on' and action=?", action.name).find(row => banned(action, JSON.parse(row.args), args));
interface Books { store: Store; clock: Clock; journal: Journal }
/** 额度从流水现算：本期做成的，加上在路上的和结果不明的。提额换了新的一条，已用的还算着。 */
export function overQuota(d: Books, row: Pending, amount = 0): string | undefined {
  const spec = JSON.parse(row.spec) as GrantSpec;
  const now = d.clock.now();
  if (dayKey(now) > dayKey(parseTime(`${spec.until} 00:00`) ?? 0)) return "授权到期了";
  if (spec.amount_max !== undefined && amount > spec.amount_max) return "单次超过上限";
  const start = new Date(atHour(now, 0));
  if (spec.period === "week") start.setDate(start.getDate() - (start.getDay() + 6) % 7);
  if (spec.period === "month") start.setDate(1);
  const used = d.store.all<{ action: number; amount: number | null }>("select action, amount from journal where kind='start' and grant_root=? and at>=?", row.root, start.getTime())
    .filter(entry => d.journal.outcome(entry.action) !== "failed");
  if (used.length >= spec.times) return "次数用完了";
  if (spec.amount_total !== undefined && used.reduce((sum, entry) => sum + (entry.amount ?? 0), amount) > spec.amount_total) return "总额不够了";
  return undefined;
}
/** 要发的字主人是不是已经看过：对话里说过，或者卡上摆过。 */
export function ownerHasSeen(d: Books, action: Action, args: Record<string, unknown>): boolean {
  const text = plain(action.words?.(args) ?? action.preview(args));
  const since = d.clock.now() - 3 * DAY;
  return !!text && (d.store.all<{ text: string }>("select text from conversation where held=0 and at>=? order by id desc", since).some(row => plain(row.text).includes(text))
    || d.store.all<Pending>("select * from grants where action=? and shown_at>=?", action.name, since).some(row => plain(action.words?.(JSON.parse(row.args)) ?? "") === text));
}
/** 命令的输出可能很长，摆给主人看的只要开头。 */
export const brief = (text: string) => text.length > 300 ? `${text.slice(0, 300)}……` : text;
export function printOf(action: string, args: Record<string, unknown>): string {
  const sorted = (value: unknown): unknown => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => [k, sorted(v)])) : value;
  return `${action} ${JSON.stringify(sorted(args))}`;
}
