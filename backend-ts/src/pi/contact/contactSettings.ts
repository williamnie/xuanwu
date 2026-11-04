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
  /** 每日上限（按用户时区自然日） */
  daily_limit: number;
  /** 同一会话每天最多几次紧急 */
  urgent_per_day: number;
  /** 有新的待决事项时发汇总 */
  notify_pending: boolean;
};

export const DEFAULT_CONTACT_SETTINGS: ContactSettings = {
  channel: "", chat_id: "", user_id: "", daily_limit: 100, urgent_per_day: 3, notify_pending: true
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
    notify_pending: typeof stored.notify_pending === "boolean" ? stored.notify_pending : fallback.notify_pending
  };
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
  if ("daily_limit" in patch) next.daily_limit = requiredInteger(patch.daily_limit, 1, 1000, "daily_limit");
  if ("urgent_per_day" in patch) next.urgent_per_day = requiredInteger(patch.urgent_per_day, 0, 50, "urgent_per_day");
  if ("notify_pending" in patch) {
    if (typeof patch.notify_pending !== "boolean") throw new ContactSettingsError("notify_pending must be a boolean");
    next.notify_pending = patch.notify_pending;
  }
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
