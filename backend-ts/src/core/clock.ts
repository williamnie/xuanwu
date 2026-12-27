/** 所有时间都从这里拿。真钟可以整体往前拨，假钟只在被拨的时候走。 */
export interface Clock { now(): number }

export class RealClock implements Clock {
  constructor(private offset = 0) {}
  now(): number { return Date.now() + this.offset; }
  forward(ms: number): void { this.offset += Math.max(0, ms); }
  get skew(): number { return this.offset; }
}

export class FakeClock implements Clock {
  constructor(private value: number) {}
  now(): number { return this.value; }
  set(value: number): void { this.value = Math.max(this.value, value); }
}

const pad = (n: number) => String(n).padStart(2, "0");
export const MINUTE = 60_000;
export const DAY = 86_400_000;
export const dayKey = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
export const hm = (ms: number) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export const weekday = (ms: number) => `周${"日一二三四五六"[new Date(ms).getDay()]}`;
/** 给人和模型看的时间：2027-03-08 周一 20:10 */
export const stamp = (ms: number, language = "zh") => `${dayKey(ms)} ${language === "en" ? new Date(ms).toLocaleDateString("en", { weekday: "short" }) : weekday(ms)} ${hm(ms)}`;
/** 当天某个整点；days 是往后几天。 */
export function atHour(ms: number, hour: number, days = 0): number {
  const d = new Date(ms);
  d.setDate(d.getDate() + days);
  d.setHours(hour, 0, 0, 0);
  return d.getTime();
}

/** 认 "2027-03-12 14:00" 这种本地时间，认不出返回 undefined。 */
export function parseTime(text: string): number | undefined {
  const match = /^\s*(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ]+(?:周.\s*)?(\d{1,2}):(\d{2})(?::\d{2})?)?\s*$/.exec(text);
  if (!match) return undefined;
  const [, y, m, d, h, min] = match.map(Number);
  if (match[4] === undefined) return undefined;
  const date = new Date(y, m - 1, d, h, min);
  return date.getMonth() === m - 1 && date.getDate() === d && h < 24 && min < 60 ? date.getTime() : undefined;
}
