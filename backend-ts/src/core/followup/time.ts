import { Refused } from "../turn.ts";

export type RepeatTodo = "daily" | "weekly" | "monthly";
const DAY = 86_400_000;
const formatters = new Map<string, Intl.DateTimeFormat>();
const digits = (n: number) => String(n).padStart(2, "0");

function formatter(zone: string): Intl.DateTimeFormat {
  const existing = formatters.get(zone);
  if (existing) return existing;
  try {
    const value = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    });
    formatters.set(zone, value);
    return value;
  } catch { throw new Refused("时区看不懂，请填 IANA 时区名称，例如 Asia/Shanghai"); }
}

export function timeZone(value?: string): string {
  return formatter(value || Intl.DateTimeFormat().resolvedOptions().timeZone).resolvedOptions().timeZone;
}

function parts(at: number, zone: string) {
  return Object.fromEntries(formatter(zone).formatToParts(at).filter(one => one.type !== "literal").map(one => [one.type, Number(one.value)]));
}
const ymd = (year: number, month: number, day: number) => `${String(year).padStart(4, "0")}-${digits(month)}-${digits(day)}`;
export function dayAt(at: number, zone: string): string {
  const p = parts(at, zone);
  return ymd(p.year, p.month, p.day);
}
export function clockAt(at: number, zone: string): string {
  const p = parts(at, zone);
  return `${digits(p.hour)}:${digits(p.minute)}`;
}

function calendar(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): Date {
  const value = new Date(0);
  value.setUTCFullYear(year, month - 1, day);
  value.setUTCHours(hour, minute, second, 0);
  return value;
}
const dayOf = (date: Date) => ymd(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
const tuple = (day: string) => day.split("-").map(Number) as [number, number, number];
export const validDay = (day: unknown): day is string => typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day)
  && !day.startsWith("0000-") && dayOf(calendar(...tuple(day))) === day;
export function addDate(day: string, count: number): string {
  const value = calendar(...tuple(day));
  value.setUTCDate(value.getUTCDate() + count);
  return dayOf(value);
}

/** 先找可能的时区偏移，再反算墙上时间。重复的一小时取第一次，跳过的时刻不悄悄改期。 */
export function localInstant(day: string, time: string, zone: string): number {
  if (!validDay(day) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Refused("时间要写成 YYYY-MM-DD HH:mm");
  const [hour, minute] = time.split(":").map(Number);
  const wall = calendar(...tuple(day), hour, minute).getTime();
  const offsets = new Set<number>();
  for (const jump of [-2 * DAY, -DAY, 0, DAY, 2 * DAY]) {
    const instant = wall + jump, p = parts(instant, zone);
    offsets.add(calendar(p.year, p.month, p.day, p.hour, p.minute, p.second).getTime() - instant);
  }
  const matches = [...offsets].map(offset => wall - offset)
    .filter(at => dayAt(at, zone) === day && clockAt(at, zone) === time).sort((a, b) => a - b);
  if (!matches.length) throw new Refused("这一天的这个本地时刻不存在，请重新选");
  return matches[0];
}

export function parseLocal(text: string, zone: string): number {
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})$/.exec(text.trim());
  if (!match) throw new Refused("时间要写成 YYYY-MM-DD HH:mm");
  return localInstant(match[1], match[2], zone);
}

export function nextPeriod(repeat: RepeatTodo, anchor: string, current: string, today: string): string {
  const earliest = [addDate(current, 1), today].sort().at(-1)!;
  if (repeat !== "monthly") {
    const days = repeat === "weekly" ? 7 : 1;
    const offset = (calendar(...tuple(earliest)).getTime() - calendar(...tuple(anchor)).getTime()) / DAY;
    return addDate(anchor, Math.max(days, Math.ceil(offset / days) * days));
  }
  const [year, month, day] = tuple(anchor), [wantYear, wantMonth] = tuple(earliest);
  const count = Math.max(1, (wantYear - year) * 12 + wantMonth - month);
  const candidate = (step: number) => dayOf(calendar(year, month + step, Math.min(day, calendar(year, month + step + 1, 0).getUTCDate())));
  const next = candidate(count);
  return next < earliest ? candidate(count + 1) : next;
}
