/**
 * TD-3 第 9 节兜底的设置：总开关、每日自动上限、放开提示阈值、计日时区。
 * 存在 `app_preferences` 的 `inbox.autonomy.settings`（JSON）。读不到或字段非法时用默认值。
 */
import type { RunnerDatabase } from "../../db/database.ts";

export const INBOX_AUTONOMY_SETTINGS_KEY = "inbox.autonomy.settings";

export type InboxAutonomySettings = {
  /** 总开关 `inbox.autonomy.enabled`，默认开 */
  enabled: boolean;
  /** 每日自动执行上限，按 time_zone 的自然日，默认 30 */
  daily_cap: number;
  /** 连续批准达到该值时提示一次"以后同类自动？"，默认 5 */
  suggest_streak: number;
  /** 计日时区 */
  time_zone: string;
};

export const DEFAULT_INBOX_AUTONOMY_SETTINGS: InboxAutonomySettings = {
  enabled: true, daily_cap: 30, suggest_streak: 5, time_zone: "Asia/Shanghai"
};

/** 同一规则放开提示的冷却期（第 6 节：7 天内不重复提示）。 */
export const AUTONOMY_SUGGEST_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;

export function readInboxAutonomySettings(db: RunnerDatabase): InboxAutonomySettings {
  const row = db.sqlite.query<{ value: string }, [string]>("select value from app_preferences where key=?").get(INBOX_AUTONOMY_SETTINGS_KEY);
  let stored: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row?.value || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) stored = parsed as Record<string, unknown>;
  } catch { stored = {}; }
  return normalizeInboxAutonomySettings(stored, DEFAULT_INBOX_AUTONOMY_SETTINGS);
}

export class InboxAutonomySettingsError extends Error {
  constructor(message: string) { super(message); this.name = "InboxAutonomySettingsError"; }
}

/** 部分更新；非法值报错（接口返回 400），不静默改成默认值。 */
export function writeInboxAutonomySettings(
  db: RunnerDatabase, patch: Record<string, unknown>, timestamp = new Date()
): { before: InboxAutonomySettings; after: InboxAutonomySettings } {
  const before = readInboxAutonomySettings(db);
  const next = { ...before };
  if ("enabled" in patch) {
    if (typeof patch.enabled !== "boolean") throw new InboxAutonomySettingsError("enabled must be a boolean");
    next.enabled = patch.enabled;
  }
  if ("daily_cap" in patch) next.daily_cap = integerIn(patch.daily_cap, 0, 1000, "daily_cap");
  if ("suggest_streak" in patch) next.suggest_streak = integerIn(patch.suggest_streak, 1, 1000, "suggest_streak");
  if ("time_zone" in patch) {
    if (typeof patch.time_zone !== "string" || !validTimeZone(patch.time_zone)) throw new InboxAutonomySettingsError("time_zone must be an IANA time zone");
    next.time_zone = patch.time_zone;
  }
  db.sqlite.run(
    "insert into app_preferences (key, value, updated_at) values (?, ?, ?) on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at",
    [INBOX_AUTONOMY_SETTINGS_KEY, JSON.stringify(next), timestamp.toISOString()]
  );
  return { before, after: next };
}

function normalizeInboxAutonomySettings(stored: Record<string, unknown>, fallback: InboxAutonomySettings): InboxAutonomySettings {
  return {
    enabled: typeof stored.enabled === "boolean" ? stored.enabled : fallback.enabled,
    daily_cap: safeInteger(stored.daily_cap, 0, 1000) ?? fallback.daily_cap,
    suggest_streak: safeInteger(stored.suggest_streak, 1, 1000) ?? fallback.suggest_streak,
    time_zone: typeof stored.time_zone === "string" && validTimeZone(stored.time_zone) ? stored.time_zone : fallback.time_zone
  };
}

function integerIn(value: unknown, min: number, max: number, name: string): number {
  const parsed = safeInteger(value, min, max);
  if (parsed === undefined) throw new InboxAutonomySettingsError(`${name} must be an integer between ${min} and ${max}`);
  return parsed;
}

function safeInteger(value: unknown, min: number, max: number): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max ? value : undefined;
}

function validTimeZone(value: string): boolean {
  try { new Intl.DateTimeFormat("en-US", { timeZone: value }); return value.trim() !== ""; } catch { return false; }
}

/** `now` 所在自然日（按 timeZone）零点对应的 UTC 时刻。 */
export function zonedDayStart(now: Date, timeZone: string): Date {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit"
  }).formatToParts(now).map((part) => [part.type, part.value]));
  const localAsUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  const offset = localAsUtc - Math.floor(now.getTime() / 1000) * 1000;
  const midnightLocalAsUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day));
  return new Date(midnightLocalAsUtc - offset);
}
