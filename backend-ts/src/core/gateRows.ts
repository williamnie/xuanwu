import type { Row } from "./db.ts";
import type { Action } from "./package.ts";

/** 关口记的账长什么样，和比对参数用的几个小工具。 */
export interface Pending extends Row {
  id: number; kind: string; action: string; args: string; print: string; state: string; cause: string; todo: number | null;
  spec: string; root: number | null; asked: string | null; shown_at: number | null; due_at: number | null; latest_at: number | null; held: number; note: string; created_at: number;
}
/** 记在动作上的起因：是哪几封信引起的、算不算主人交代的。 */
export interface Cause { turn: number; from: string; name: string; byOwner: boolean; mails: number[]; words: string; approved?: boolean; job?: string; /** 主人在哪个页面上亲手做的。 */ hand?: string; deviceId?: string; /** 放行后的新一轮露面时间戳。 */ releasedAt?: number }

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
/** 命令的输出可能很长，摆给主人看的只要开头。 */
export const brief = (text: string) => text.length > 300 ? `${text.slice(0, 300)}……` : text;
export function printOf(action: string, args: Record<string, unknown>): string {
  const sorted = (value: unknown): unknown => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => [k, sorted(v)])) : value;
  return `${action} ${JSON.stringify(sorted(args))}`;
}
