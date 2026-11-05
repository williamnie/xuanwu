/**
 * TD-6 第 4 节：用户作息（用户级，区别于项目的 `quiet_hours_json`）。
 *
 * 存 `app_preferences` 的 `pi.user_schedule`（JSON）。读不到或字段非法时用默认值（沿用朱雀：周一到周五
 * 9:00–19:00，早报 8:45，晚报 19:15）。写入时非法值报错，不静默改成默认值。
 *
 * - 工作日用 0=周日 … 6=周六（与朱雀、`Date.getDay` 一致），按设置时区的本地日期算。
 * - `work_end` 早于 `work_start` 表示跨午夜的班：班次属于开始那天（周五 22:00–06:00 的班一直持续到周六 06:00）。
 * - 作息只作用于联系我渠道的投递（4.2）；项目生命周期通知仍按项目静默时段，路由到联系我渠道时两者取并集。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { zonedParts, zonedTimeToUtc } from "../../schedule/cronSchedule.ts";

export const USER_SCHEDULE_KEY = "pi.user_schedule";

export type UserSchedule = {
  timezone: string;
  workdays: number[];
  work_start: string;
  work_end: string;
  /** null 表示不发 */
  morning_brief: string | null;
  evening_brief: string | null;
  off_duty: { hold_notices: boolean; hold_pending_digest: boolean };
  /** 5.4：简报启用时，项目通知日报不再发到联系我渠道 */
  briefs: { replace_daily_digest: boolean };
};

/**
 * 服务器所在时区；用户没在设置里选过时区时用它（不写死某个时区）。
 * 用户的时区是整个玄武的本地时间口径：分拣、提醒、简报、作息、放权日上限和页面显示都读它。
 */
export function systemTimeZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (zone && validTimeZone(zone)) return zone;
  } catch { /* 极少数运行时没有 Intl 时区数据 */ }
  return "UTC";
}

/** timezone 是取值器：每次读都按当前服务器时区，不在模块加载时定死。 */
export const DEFAULT_USER_SCHEDULE: UserSchedule = {
  get timezone() { return systemTimeZone(); },
  workdays: [1, 2, 3, 4, 5],
  work_start: "09:00",
  work_end: "19:00",
  morning_brief: "08:45",
  evening_brief: "19:15",
  off_duty: { hold_notices: true, hold_pending_digest: true },
  briefs: { replace_daily_digest: true }
};

export class UserScheduleError extends Error {
  constructor(message: string) { super(message); this.name = "UserScheduleError"; }
}

/** 用户时区与它的来源：user = 用户在设置里选过；system = 没选过，用服务器时区。 */
export function readUserTimeZone(db: RunnerDatabase): { time_zone: string; source: "user" | "system" } {
  const stored = storedSchedule(db);
  if (typeof stored.timezone === "string" && validTimeZone(stored.timezone)) return { time_zone: stored.timezone, source: "user" };
  return { time_zone: systemTimeZone(), source: "system" };
}

function storedSchedule(db: RunnerDatabase): Record<string, unknown> {
  const row = db.sqlite.query<{ value: string }, [string]>("select value from app_preferences where key=?").get(USER_SCHEDULE_KEY);
  try {
    const parsed = JSON.parse(row?.value || "{}") as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch { /* 坏数据按未设置处理 */ }
  return {};
}

export function readUserSchedule(db: RunnerDatabase): UserSchedule {
  return normalizeStored(storedSchedule(db));
}

/** 部分更新；非法值抛 UserScheduleError（接口返回 400）。 */
export function writeUserSchedule(
  db: RunnerDatabase, patch: Record<string, unknown>, timestamp = new Date()
): { before: UserSchedule; after: UserSchedule } {
  const before = readUserSchedule(db);
  const next: UserSchedule = structuredClone(before);
  if ("timezone" in patch) {
    if (typeof patch.timezone !== "string" || !validTimeZone(patch.timezone)) throw new UserScheduleError("timezone must be an IANA time zone");
    next.timezone = patch.timezone;
  }
  if ("workdays" in patch) {
    const days = workdays(patch.workdays);
    if (!days) throw new UserScheduleError("workdays must be a list of integers 0-6 (0 = Sunday)");
    next.workdays = days;
  }
  for (const key of ["work_start", "work_end"] as const) {
    if (!(key in patch)) continue;
    if (!isClock(patch[key])) throw new UserScheduleError(`${key} must be HH:MM`);
    next[key] = patch[key] as string;
  }
  for (const key of ["morning_brief", "evening_brief"] as const) {
    if (!(key in patch)) continue;
    if (patch[key] !== null && !isClock(patch[key])) throw new UserScheduleError(`${key} must be HH:MM or null`);
    next[key] = patch[key] as string | null;
  }
  if ("off_duty" in patch) {
    const value = record(patch.off_duty);
    if (!value) throw new UserScheduleError("off_duty must be an object");
    for (const key of ["hold_notices", "hold_pending_digest"] as const) {
      if (!(key in value)) continue;
      if (typeof value[key] !== "boolean") throw new UserScheduleError(`off_duty.${key} must be a boolean`);
      next.off_duty[key] = value[key] as boolean;
    }
  }
  if ("briefs" in patch) {
    const value = record(patch.briefs);
    if (!value) throw new UserScheduleError("briefs must be an object");
    if ("replace_daily_digest" in value) {
      if (typeof value.replace_daily_digest !== "boolean") throw new UserScheduleError("briefs.replace_daily_digest must be a boolean");
      next.briefs.replace_daily_digest = value.replace_daily_digest;
    }
  }
  if (next.work_start === next.work_end) throw new UserScheduleError("work_start and work_end must differ");
  db.sqlite.run(
    "insert into app_preferences (key, value, updated_at) values (?, ?, ?) on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at",
    [USER_SCHEDULE_KEY, JSON.stringify(next), timestamp.toISOString()]
  );
  return { before, after: next };
}

// ---- 作息判定 ----

type LocalDate = { year: number; month: number; day: number };

/** 现在是不是在班（上班时间）。下班即值守。 */
export function isOnDuty(schedule: UserSchedule, now: Date): boolean {
  const today = localDate(now, schedule.timezone);
  for (const offset of [-1, 0]) {
    const shift = shiftOn(schedule, addDays(today, offset));
    if (shift && shift.start.getTime() <= now.getTime() && now.getTime() < shift.end.getTime()) return true;
  }
  return false;
}

/** 下一个上班开始时间（严格晚于 now）；没有工作日时返回 ""。 */
export function nextWorkStart(schedule: UserSchedule, now: Date): string {
  const today = localDate(now, schedule.timezone);
  for (let offset = 0; offset <= 8; offset++) {
    const shift = shiftOn(schedule, addDays(today, offset));
    if (shift && shift.start.getTime() > now.getTime()) return shift.start.toISOString();
  }
  return "";
}

/** 4.2：用户作息作为 quietResumeAt 的一个来源。在班返回 ""，下班返回下一个上班开始时间。 */
export function userQuietResumeAt(schedule: UserSchedule, now: Date): string {
  return isOnDuty(schedule, now) ? "" : nextWorkStart(schedule, now);
}

/** 本地日期是不是工作日。 */
export function isWorkday(schedule: UserSchedule, now: Date): boolean {
  return schedule.workdays.includes(weekdayOf(localDate(now, schedule.timezone)));
}

/** 设置时区里的本地日期 YYYY-MM-DD。 */
export function localDateKey(now: Date, timezone: string): string {
  const date = localDate(now, timezone);
  return `${date.year}-${pad(date.month)}-${pad(date.day)}`;
}

/** 今天（本地日期）某个钟点对应的 UTC 时刻。 */
export function todayAt(now: Date, timezone: string, clock: string): Date {
  return at(localDate(now, timezone), clock, timezone);
}

function shiftOn(schedule: UserSchedule, date: LocalDate): { start: Date; end: Date } | null {
  if (!schedule.workdays.includes(weekdayOf(date))) return null;
  const start = at(date, schedule.work_start, schedule.timezone);
  const crossesMidnight = schedule.work_end <= schedule.work_start;
  const end = at(crossesMidnight ? addDays(date, 1) : date, schedule.work_end, schedule.timezone);
  return { start, end };
}

function at(date: LocalDate, clock: string, timezone: string): Date {
  const [hour, minute] = clock.split(":").map(Number) as [number, number];
  return zonedTimeToUtc({ ...date, hour, minute, second: 0, weekday: weekdayOf(date) }, timezone);
}

function localDate(now: Date, timezone: string): LocalDate {
  const parts = zonedParts(now, timezone);
  return { year: parts.year, month: parts.month, day: parts.day };
}

function addDays(date: LocalDate, days: number): LocalDate {
  const value = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return { year: value.getUTCFullYear(), month: value.getUTCMonth() + 1, day: value.getUTCDate() };
}

function weekdayOf(date: LocalDate): number {
  return new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
}

// ---- 校验与归一 ----

function normalizeStored(stored: Record<string, unknown>): UserSchedule {
  const fallback = DEFAULT_USER_SCHEDULE;
  const offDuty = record(stored.off_duty) ?? {};
  const briefs = record(stored.briefs) ?? {};
  const workStart = isClock(stored.work_start) ? stored.work_start : fallback.work_start;
  const workEnd = isClock(stored.work_end) && stored.work_end !== workStart ? stored.work_end : fallback.work_end;
  return {
    timezone: typeof stored.timezone === "string" && validTimeZone(stored.timezone) ? stored.timezone : systemTimeZone(),
    workdays: workdays(stored.workdays) ?? [...fallback.workdays],
    work_start: workStart,
    work_end: workEnd === workStart ? fallback.work_end : workEnd,
    morning_brief: briefClock(stored, "morning_brief", fallback.morning_brief),
    evening_brief: briefClock(stored, "evening_brief", fallback.evening_brief),
    off_duty: {
      hold_notices: typeof offDuty.hold_notices === "boolean" ? offDuty.hold_notices : fallback.off_duty.hold_notices,
      hold_pending_digest: typeof offDuty.hold_pending_digest === "boolean" ? offDuty.hold_pending_digest : fallback.off_duty.hold_pending_digest
    },
    briefs: {
      replace_daily_digest: typeof briefs.replace_daily_digest === "boolean" ? briefs.replace_daily_digest : fallback.briefs.replace_daily_digest
    }
  };
}

function briefClock(stored: Record<string, unknown>, key: "morning_brief" | "evening_brief", fallback: string | null): string | null {
  if (!(key in stored)) return fallback;
  if (stored[key] === null) return null;
  return isClock(stored[key]) ? stored[key] as string : fallback;
}

function workdays(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  if (!value.every((day) => typeof day === "number" && Number.isInteger(day) && day >= 0 && day <= 6)) return null;
  return [...new Set(value as number[])].sort((a, b) => a - b);
}

function isClock(value: unknown): value is string {
  return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function validTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format(new Date());
    return value.trim() !== "";
  } catch { return false; }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}
