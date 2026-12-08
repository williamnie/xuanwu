/**
 * TD-3 第 9 节兜底的设置：总开关、每日自动上限、放开提示阈值、计日时区。
 * 存在 `app_preferences` 的 `inbox.autonomy.settings`（JSON）。读不到或字段非法时用默认值。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { readUserTimeZone, systemTimeZone } from "../contact/userSchedule.ts";

export const INBOX_AUTONOMY_SETTINGS_KEY = "inbox.autonomy.settings";

export type InboxAutonomySettings = {
  /** 总开关 `inbox.autonomy.enabled`，默认开 */
  enabled: boolean;
  /** 每日自动执行上限，按 time_zone 的自然日，默认不限（null） */
  daily_cap: number | null;
  /** 连续批准达到该值时提示一次"以后同类自动？"，默认 5 */
  suggest_streak: number;
  /** ADR-XW-0101：按技能办（skill.run:<技能名>）的放开提示阈值，默认 3 */
  skill_suggest_streak: number;
  /** 计日时区：只读，等于用户时区（设置 · 通用），这里不再单独保存 */
  time_zone: string;
  /** 认出项目的工程活默认直接建 triage issue（不入队），默认开；关掉后回到"每次问" */
  default_auto_triage_issue: boolean;
};

export const DEFAULT_INBOX_AUTONOMY_SETTINGS: InboxAutonomySettings = {
  enabled: true, daily_cap: null, suggest_streak: 3, skill_suggest_streak: 3, get time_zone() { return systemTimeZone(); }, default_auto_triage_issue: true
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
  return { ...normalizeInboxAutonomySettings(stored, DEFAULT_INBOX_AUTONOMY_SETTINGS), time_zone: readUserTimeZone(db).time_zone };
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
  if ("daily_cap" in patch) next.daily_cap = patch.daily_cap === null ? null : integerIn(patch.daily_cap, 0, 1000, "daily_cap");
  if ("suggest_streak" in patch) next.suggest_streak = integerIn(patch.suggest_streak, 1, 1000, "suggest_streak");
  if ("skill_suggest_streak" in patch) next.skill_suggest_streak = integerIn(patch.skill_suggest_streak, 1, 1000, "skill_suggest_streak");
  if ("default_auto_triage_issue" in patch) {
    if (typeof patch.default_auto_triage_issue !== "boolean") throw new InboxAutonomySettingsError("default_auto_triage_issue must be a boolean");
    next.default_auto_triage_issue = patch.default_auto_triage_issue;
  }
  if ("time_zone" in patch) {
    throw new InboxAutonomySettingsError("time_zone is the user time zone; change it in settings (PUT /api/i18n time_zone)");
  }
  const { time_zone: _derived, ...stored } = next;
  db.sqlite.run(
    "insert into app_preferences (key, value, updated_at) values (?, ?, ?) on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at",
    [INBOX_AUTONOMY_SETTINGS_KEY, JSON.stringify(stored), timestamp.toISOString()]
  );
  return { before, after: next };
}

function normalizeInboxAutonomySettings(stored: Record<string, unknown>, fallback: InboxAutonomySettings): InboxAutonomySettings {
  return {
    enabled: typeof stored.enabled === "boolean" ? stored.enabled : fallback.enabled,
    daily_cap: safeInteger(stored.daily_cap, 0, 1000) ?? fallback.daily_cap,
    suggest_streak: safeInteger(stored.suggest_streak, 1, 1000) ?? fallback.suggest_streak,
    skill_suggest_streak: safeInteger(stored.skill_suggest_streak, 1, 1000) ?? fallback.skill_suggest_streak,
    time_zone: fallback.time_zone,
    default_auto_triage_issue: typeof stored.default_auto_triage_issue === "boolean" ? stored.default_auto_triage_issue : fallback.default_auto_triage_issue
  };
}

function integerIn(value: unknown, min: number, max: number, name: string): number {
  const parsed = safeInteger(value, min, max);
  if (parsed === undefined) throw new InboxAutonomySettingsError(`${name} must be an integer between ${min} and ${max}`);
  return parsed;
}

export function safeInteger(value: unknown, min: number, max: number): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max ? value : undefined;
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
