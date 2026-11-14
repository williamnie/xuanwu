/**
 * TD-6 第 3.1 节：联系我渠道设置（形态 A：玄武已配置的飞书机器人或 Telegram）。
 *
 * 存 `app_preferences` 的 `pi.contact.settings`。`channel` 为空表示没有配置联系我。
 * 收件目标与审批身份分开：`chat_id` 足以投递，`user_id` 为空时文本审批关闭。
 * 形态 B（来源插件的指定会话）第一版不做。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import type { NotificationRoute } from "../../notifications/unifiedNotificationPipeline.model.ts";
import { cleanString } from "../../util/values.ts";

export const CONTACT_SETTINGS_KEY = "pi.contact.settings";
export const CONTACT_BINDING_KEY = "pi.contact.binding";
export const CONTACT_CHANNELS = ["feishu", "telegram"] as const;
export type ContactChannel = typeof CONTACT_CHANNELS[number];

export type ContactSettings = {
  /** "" 表示没有配置 */
  channel: ContactChannel | "";
  /** 用户本人和机器人的单聊会话 id */
  chat_id: string;
  /** 用户本人在该渠道里的 id（飞书 open_id / user_id，Telegram user id） */
  user_id: string;
  /** 每日上限（按用户时区自然日）；null 表示不限 */
  daily_limit: number | null;
  /** 同一会话每天最多几次紧急；null 表示不限 */
  urgent_per_day: number | null;
  /** 有新的待决事项时发汇总 */
  notify_pending: boolean;
  /** R7 主动回合：叫醒玄武看一眼的频率（真正发出去的话仍受上面的上限约束） */
  proactive: ProactiveSettings;
};

export type ProactiveSettings = {
  /** 总开关：关掉后早晚报回到按事实清单写，不做午间和事件回合 */
  enabled: boolean;
  /** 要你定的事等了多少分钟才提醒 */
  wait_minutes: number;
  /** 事件回合每天最多几次；null = 不限，0 = 关掉事件回合 */
  event_daily_limit: number | null;
  /** 两次事件回合之间至少隔多少分钟；null 或 0 表示没有间隔 */
  event_min_gap_minutes: number | null;
  /** 午间回合 */
  midday_enabled: boolean;
  /** 午间回合时刻（HH:MM，用户时区） */
  midday_at: string;
};

export const DEFAULT_PROACTIVE_SETTINGS: ProactiveSettings = {
  enabled: true, wait_minutes: 60, event_daily_limit: null, event_min_gap_minutes: null, midday_enabled: true, midday_at: "12:30"
};

export const DEFAULT_CONTACT_SETTINGS: ContactSettings = {
  channel: "", chat_id: "", user_id: "", daily_limit: null, urgent_per_day: null, notify_pending: true,
  proactive: DEFAULT_PROACTIVE_SETTINGS
};

export class ContactSettingsError extends Error {
  constructor(message: string) { super(message); this.name = "ContactSettingsError"; }
}

export function readContactSettings(db: RunnerDatabase): ContactSettings {
  const row = db.sqlite.query<{ value: string }, [string]>("select value from app_preferences where key=?").get(CONTACT_SETTINGS_KEY);
  let stored: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row?.value || "{}") as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) stored = parsed as Record<string, unknown>;
  } catch { stored = {}; }
  const fallback = DEFAULT_CONTACT_SETTINGS;
  const channel = isContactChannel(stored.channel) ? stored.channel : "";
  const chatID = cleanString(stored.chat_id);
  const userID = cleanString(stored.user_id);
  const configured = channel !== "" && chatID !== "";
  return {
    channel: configured ? channel : "",
    chat_id: configured ? chatID : "",
    user_id: configured ? userID : "",
    daily_limit: integerIn(stored.daily_limit, 1, 1000) ?? fallback.daily_limit,
    urgent_per_day: integerIn(stored.urgent_per_day, 0, 50) ?? fallback.urgent_per_day,
    notify_pending: typeof stored.notify_pending === "boolean" ? stored.notify_pending : fallback.notify_pending,
    proactive: readProactive(stored.proactive)
  };
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

function readProactive(value: unknown): ProactiveSettings {
  const stored = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const fallback = DEFAULT_PROACTIVE_SETTINGS;
  return {
    enabled: typeof stored.enabled === "boolean" ? stored.enabled : fallback.enabled,
    wait_minutes: integerIn(stored.wait_minutes, 10, 1440) ?? fallback.wait_minutes,
    event_daily_limit: integerIn(stored.event_daily_limit, 0, 100) ?? fallback.event_daily_limit,
    event_min_gap_minutes: integerIn(stored.event_min_gap_minutes, 0, 720) ?? fallback.event_min_gap_minutes,
    midday_enabled: typeof stored.midday_enabled === "boolean" ? stored.midday_enabled : fallback.midday_enabled,
    midday_at: typeof stored.midday_at === "string" && HHMM.test(stored.midday_at) ? stored.midday_at : fallback.midday_at
  };
}

function patchProactive(before: ProactiveSettings, value: unknown): ProactiveSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ContactSettingsError("proactive must be an object");
  const patch = value as Record<string, unknown>;
  const next = { ...before };
  for (const key of Object.keys(patch)) if (!(key in DEFAULT_PROACTIVE_SETTINGS)) throw new ContactSettingsError(`unknown proactive setting: ${key}`);
  for (const key of ["enabled", "midday_enabled"] as const) {
    if (key in patch) {
      if (typeof patch[key] !== "boolean") throw new ContactSettingsError(`proactive.${key} must be a boolean`);
      next[key] = patch[key] as boolean;
    }
  }
  if ("wait_minutes" in patch) next.wait_minutes = requiredInteger(patch.wait_minutes, 10, 1440, "proactive.wait_minutes");
  if ("event_daily_limit" in patch) next.event_daily_limit = patch.event_daily_limit === null ? null : requiredInteger(patch.event_daily_limit, 0, 100, "proactive.event_daily_limit");
  if ("event_min_gap_minutes" in patch) next.event_min_gap_minutes = patch.event_min_gap_minutes === null ? null : requiredInteger(patch.event_min_gap_minutes, 0, 720, "proactive.event_min_gap_minutes");
  if ("midday_at" in patch) {
    if (typeof patch.midday_at !== "string" || !HHMM.test(patch.midday_at)) throw new ContactSettingsError("proactive.midday_at must be HH:MM");
    next.midday_at = patch.midday_at;
  }
  return next;
}

/** 部分更新；`channel: ""` 或 null 清除联系我。非法值抛 ContactSettingsError。 */
export function writeContactSettings(
  db: RunnerDatabase, patch: Record<string, unknown>, timestamp = new Date()
): { before: ContactSettings; after: ContactSettings } {
  return db.transaction(() => writeSettings(db, patch, timestamp)).immediate();
}

function writeSettings(
  db: RunnerDatabase, patch: Record<string, unknown>, timestamp: Date
): { before: ContactSettings; after: ContactSettings } {
  const before = readContactSettings(db);
  const next: ContactSettings = { ...before };
  if ("channel" in patch) {
    const channel = patch.channel === null ? "" : cleanString(patch.channel);
    if (channel !== "" && !isContactChannel(channel)) {
      throw new ContactSettingsError(`channel must be one of ${CONTACT_CHANNELS.join(", ")} (or empty to disable)`);
    }
    next.channel = channel as ContactChannel | "";
  }
  if ("chat_id" in patch) next.chat_id = cleanString(patch.chat_id);
  const targetChanged = next.channel !== before.channel || next.chat_id !== before.chat_id;
  // 新目标不能继承旧身份；内部可信调用仍可显式写入已验证的身份。
  if (targetChanged) next.user_id = "";
  if ("user_id" in patch) next.user_id = cleanString(patch.user_id);
  if ("daily_limit" in patch) next.daily_limit = patch.daily_limit === null ? null : requiredInteger(patch.daily_limit, 1, 1000, "daily_limit");
  if ("urgent_per_day" in patch) next.urgent_per_day = patch.urgent_per_day === null ? null : requiredInteger(patch.urgent_per_day, 0, 50, "urgent_per_day");
  if ("notify_pending" in patch) {
    if (typeof patch.notify_pending !== "boolean") throw new ContactSettingsError("notify_pending must be a boolean");
    next.notify_pending = patch.notify_pending;
  }
  if ("proactive" in patch) next.proactive = patchProactive(before.proactive, patch.proactive);
  if (next.channel === "") {
    next.chat_id = "";
    next.user_id = "";
  } else if (next.chat_id === "") {
    throw new ContactSettingsError("chat_id is required when a contact channel is set");
  }
  db.sqlite.run(
    "insert into app_preferences (key, value, updated_at) values (?, ?, ?) on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at",
    [CONTACT_SETTINGS_KEY, JSON.stringify(next), timestamp.toISOString()]
  );
  if (targetChanged || next.user_id !== before.user_id) {
    db.sqlite.run("delete from app_preferences where key=?", [CONTACT_BINDING_KEY]);
  }
  return { before, after: next };
}

export function contactRoute(settings: ContactSettings): NotificationRoute | null {
  if (settings.channel === "" || settings.chat_id === "") return null;
  return { channel: settings.channel, chatID: settings.chat_id };
}

/** 一个通知路由是否指向联系我渠道（同一渠道的同一会话）。 */
export function isContactRoute(settings: ContactSettings, route: { channel: string; chatID?: string }): boolean {
  return settings.channel !== "" && route.channel === settings.channel && cleanString(route.chatID) === settings.chat_id;
}

/** 第 8 节第 1 条：只有联系我会话里、已认证的用户本人发的消息才可能是指令。 */
export function isContactSender(
  settings: ContactSettings, input: { channel: string; chatID: string; senderIDs: string[] }
): boolean {
  if (settings.channel === "" || settings.user_id === "") return false;
  if (input.channel !== settings.channel || cleanString(input.chatID) !== settings.chat_id) return false;
  return input.senderIDs.map(cleanString).filter(Boolean).includes(settings.user_id);
}

function isContactChannel(value: unknown): value is ContactChannel {
  return typeof value === "string" && (CONTACT_CHANNELS as readonly string[]).includes(value);
}

function integerIn(value: unknown, min: number, max: number): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max ? value : undefined;
}

function requiredInteger(value: unknown, min: number, max: number, name: string): number {
  const parsed = integerIn(value, min, max);
  if (parsed === undefined) throw new ContactSettingsError(`${name} must be an integer between ${min} and ${max}`);
  return parsed;
}
