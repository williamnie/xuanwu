/**
 * 助理的名字（2026-11-28 用户要求）：玄武是产品名，也是助理的默认名字；用户可以在手机「我」里给自己的助理改名。
 * 改名只影响助理怎么称呼自己、App 里怎么称呼它；产品名、升级提示等仍叫玄武。
 */
import type { RunnerDatabase } from "../db/database.ts";
import { bt } from "../i18n/text.ts";

export const DEFAULT_ASSISTANT_NAME = () => (bt("b.app.assistantName.1"));
export const ASSISTANT_NAME_PREFERENCE_KEY = "app.assistant_name";
export const ASSISTANT_NAME_MAX = 12;

/** 去掉首尾空白；空、超长或含换行的名字不收。 */
export function normalizeAssistantName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  if (!name || [...name].length > ASSISTANT_NAME_MAX || /[\r\n\t]/.test(name)) return null;
  return name;
}

export function assistantName(db: RunnerDatabase): string {
  const row = db.sqlite.query<{ value: unknown }, [string]>("select value from app_preferences where key=?").get(ASSISTANT_NAME_PREFERENCE_KEY);
  return normalizeAssistantName(row?.value) ?? DEFAULT_ASSISTANT_NAME();
}

export function saveAssistantName(db: RunnerDatabase, name: string, now = new Date()): void {
  db.sqlite.run(`insert into app_preferences (key, value, updated_at) values (?, ?, ?)
    on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at`, [ASSISTANT_NAME_PREFERENCE_KEY, name, now.toISOString()]);
}

/** 放进每回合上下文：默认名字时不加，改名后立即生效。 */
export function assistantNamePrompt(db: RunnerDatabase): string {
  const name = assistantName(db);
  if (name === DEFAULT_ASSISTANT_NAME()) return "";
  return `Your name: the user named you "${name}". Refer to yourself as ${name}, not 玄武; 玄武 (Xuanwu) is the product's name.`;
}
