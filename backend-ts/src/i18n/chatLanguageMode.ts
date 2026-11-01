/**
 * TD-7 第 6 节：persona 的 `language_mode` 不进 Soul，转为系统设置 `chat.language_mode`，由代码确定性执行。
 * - `system`：对话最终回复用系统语言；
 * - `follow_user`：对话最终回复跟随当前用户消息的语言（由 `conversationOutputLanguage` 推断），内部结构化字段与非对话场景仍用系统语言。
 */
import type { RunnerDatabase } from "../db/database.ts";

export const CHAT_LANGUAGE_MODES = ["system", "follow_user"] as const;
export type ChatLanguageMode = typeof CHAT_LANGUAGE_MODES[number];
export const CHAT_LANGUAGE_MODE_PREFERENCE_KEY = "chat.language_mode";

export function chatLanguageMode(db: RunnerDatabase): ChatLanguageMode {
  const row = db.sqlite.query<{ value: unknown }, [string]>(
    "select value from app_preferences where key=?"
  ).get(CHAT_LANGUAGE_MODE_PREFERENCE_KEY);
  return row?.value === "follow_user" ? "follow_user" : "system";
}

export function parseChatLanguageMode(value: unknown): ChatLanguageMode {
  if (value === "system" || value === "follow_user") return value;
  throw new Error(`chat_language_mode must be one of: ${CHAT_LANGUAGE_MODES.join(", ")}`);
}

export function saveChatLanguageMode(db: RunnerDatabase, value: unknown, now = new Date()): ChatLanguageMode {
  const mode = parseChatLanguageMode(value);
  db.sqlite.run(
    `insert into app_preferences (key, value, updated_at) values (?, ?, ?)
     on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at`,
    [CHAT_LANGUAGE_MODE_PREFERENCE_KEY, mode, now.toISOString()]
  );
  return mode;
}

/** 对话会话固定规则里的语言语句（原在 personaPrompt 中）。 */
export function chatLanguageModePrompt(mode: ChatLanguageMode): string {
  return mode === "follow_user"
    ? "For final Chat prose only, follow the language of the current user message. Internal structured fields and every non-chat profile still follow the system-language contract."
    : "Use the current system language for final Chat prose.";
}
