import type { TalkDay } from "../../../backend-ts/src/core/web/history.ts";

// 用中枢给出的日期和记录编号，不能按客户端时区重分，也不能拿消息正文当会话标识。
export function dayRows(today: string, count: number, past: TalkDay[]) {
  const byDate = new Map(past.filter((x) => x.day < today).map((x) => [x.day, x]));
  if (count > 0) byDate.set(today, { day: today, count });
  return [...byDate.values()].sort((a, b) => b.day.localeCompare(a.day));
}
export function dayLabel(day: string, today: string) {
  if (day === today) return "今天";
  if (Date.parse(today) - Date.parse(day) === 86400000) return "昨天";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "UTC",
    year: day.slice(0, 4) === today.slice(0, 4) ? undefined : "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
  }).format(new Date(day));
}
export function mergeLines<T extends { at: number; id: number }>(all: T[], recent: T[]) {
  const keep = new Map(all.map((line) => [line.id, line]));
  for (const line of recent) keep.set(line.id, line);
  return [...keep.values()].sort((a, b) => a.at - b.at || a.id - b.id);
}
