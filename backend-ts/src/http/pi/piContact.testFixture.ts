// TD-6 测试夹具。全部为构造数据，不含任何真实会话、联系人或私人导出。
import { writeContactSettings } from "../../pi/contact/contactSettings.ts";
import { autonomyFixture, type AutonomyFixture } from "./piInboxAutonomy.testFixture.ts";

export const contactFixture = (prefix: string) => autonomyFixture(prefix);
export const CHAT = "tg-chat-owner";
export const USER_ID = "tg-user-owner";
export const SH = (local: string) => new Date(`${local}+08:00`);
/** 周一上班 */
export const ON_DUTY = SH("2026-11-02T10:00:00");
/** 周日晚上 */
export const OFF_DUTY = SH("2026-11-01T22:00:00");
export const NEXT_START = SH("2026-11-02T09:00:00").toISOString();

export function configure(f: AutonomyFixture, patch: Record<string, unknown> = {}) {
  writeContactSettings(f.db, { channel: "telegram", chat_id: CHAT, user_id: USER_ID, ...patch });
}

export function outbox(f: AutonomyFixture): Array<{ id: number; content: string; target_chat_id: string }> {
  return f.db.sqlite.query<{ id: number; content: string; target_chat_id: string }, []>(
    "select id, content, target_chat_id from sync_outbox where source='telegram' order by id"
  ).all();
}

export function fromOwner(text: string, overrides: Partial<{ chatID: string; senderIDs: string[]; channel: string }> = {}) {
  return { channel: "telegram", chatID: CHAT, senderIDs: [USER_ID], text, ...overrides };
}
