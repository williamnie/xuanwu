/**
 * 会话完成提醒（ADR-XW-0099 2.11 修订 2026-11-16，用户要求）：桌面上 claude / codex 跑完一轮后手机怎么提醒。
 * - `unseen`（默认）：等 {@link UNSEEN_AFTER_MS}，桌面上没人接着说才出卡并推送；
 * - `immediate`：跑完就出卡，并跳过刚离开 App 的宽限期立即推送；
 * - `off`：照常（等 2 分钟）出卡，但不推送。
 */
import type { RunnerDatabase } from "../db/database.ts";

export const SESSION_NOTIFY_MODES = ["immediate", "unseen", "off"] as const;
export type SessionNotifyMode = typeof SESSION_NOTIFY_MODES[number];
export const SESSION_NOTIFY_PREFERENCE_KEY = "app.session_notify";
/** A finished turn becomes a card only after nobody answered it on the desktop for this long. */
export const UNSEEN_AFTER_MS = 2 * 60_000;

export function sessionNotifyMode(db: RunnerDatabase): SessionNotifyMode {
  const row = db.sqlite.query<{ value: unknown }, [string]>("select value from app_preferences where key=?").get(SESSION_NOTIFY_PREFERENCE_KEY);
  return row?.value === "immediate" || row?.value === "off" ? row.value : "unseen";
}

export function saveSessionNotifyMode(db: RunnerDatabase, mode: SessionNotifyMode, now = new Date()): void {
  db.sqlite.run(`insert into app_preferences (key, value, updated_at) values (?, ?, ?)
    on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at`, [SESSION_NOTIFY_PREFERENCE_KEY, mode, now.toISOString()]);
}

/** 跑完多久没人接才出卡：只有「立即」不等。 */
export function sessionUnseenDelayMs(mode: SessionNotifyMode): number {
  return mode === "immediate" ? 0 : UNSEEN_AFTER_MS;
}
