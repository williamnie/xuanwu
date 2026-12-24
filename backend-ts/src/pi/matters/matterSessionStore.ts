/** ADR-XW-0104：一件事一段会话。会话 id 由事项 id 决定，动作记录上的 conversation_id 因此能找回是哪件事发起的。 */
import { existsSync } from "node:fs";
import type { RunnerDatabase } from "../../db/database.ts";

export const MATTER_CONVERSATION_PREFIX = "xuanwu-matter-";

export type MatterSession = { session_file: string; seen_event_id: number };

export const matterConversationId = (matterId: number): string => `${MATTER_CONVERSATION_PREFIX}${matterId}`;

export function matterIdOfConversation(conversationId: string | undefined): number | null {
  const id = conversationId?.startsWith(MATTER_CONVERSATION_PREFIX) ? Number(conversationId.slice(MATTER_CONVERSATION_PREFIX.length)) : 0;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function matterSession(db: RunnerDatabase, matterId: number): MatterSession {
  return db.sqlite.query<MatterSession, [number]>("select session_file, seen_event_id from matter_sessions where matter_id = ?").get(matterId)
    ?? { session_file: "", seen_event_id: 0 };
}

/** 会话文件真的还在。只记着路径不算：文件没了会开一段新会话，之前说过的都得重新说。 */
export const canResumeSession = (session: MatterSession): boolean => session.session_file !== "" && existsSync(session.session_file);

export function saveMatterSession(db: RunnerDatabase, matterId: number, patch: Partial<MatterSession>, now = new Date()): void {
  const next = { ...matterSession(db, matterId), ...patch };
  db.sqlite.run(`insert into matter_sessions (matter_id, session_file, seen_event_id, created_at, updated_at) values (?, ?, ?, ?, ?)
    on conflict(matter_id) do update set session_file = excluded.session_file, seen_event_id = excluded.seen_event_id, updated_at = excluded.updated_at`,
    [matterId, next.session_file, next.seen_event_id, now.toISOString(), now.toISOString()]);
}
