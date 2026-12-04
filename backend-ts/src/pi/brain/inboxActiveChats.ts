import type { RunnerDatabase } from "../../db/database.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { listInboxDecisions } from "../../db/repositories/inbox/inboxDecisions.ts";
import { listInboxChatMessages } from "../../db/repositories/inbox/inboxEvents.ts";
import { effectiveTier } from "../inbox/effectiveInboxTier.ts";

/**
 * inbox_overview 里的「今天活跃的会话」：每个会话最近几条消息（按时间顺序、截短）和最近一次分拣结论。
 *
 * 线上 2026-11-19：概览只给计数，玄武答"今天谁找过我""钉钉里有什么重要的"要对每个会话各调一次
 * inbox_chat_read（五六次，二三十秒）。有了这一段，多数问题一次概览就能答；要看全文再读单个会话。
 * 条数和字数都有上限，整段远小于工具输出上限。被用户排除的会话不列。
 */
export const ACTIVE_CHAT_LIMIT = 6;
const MESSAGES_PER_CHAT = 3;
const MESSAGE_CHARS = 70;
const REASON_CHARS = 60;

export type ActiveInboxChat = {
  chat_id: number;
  label: string;
  source: string;
  messages_in_window: number;
  last_at: string;
  recent: Array<{ at: string; sender: string; is_self: boolean; text: string }>;
  latest_triage?: { conclusion: string; reason: string };
};

export function activeInboxChats(db: RunnerDatabase, window: { from: string; to: string }, limit = ACTIVE_CHAT_LIMIT): ActiveInboxChat[] {
  const rows = db.sqlite.query<{ inbox_chat_id: number; n: number; last_at: string }, [string, string]>(`
    select inbox_chat_id, count(*) as n, max(received_at) as last_at from external_events
    where inbox_chat_id>0 and is_self=0 and julianday(received_at) > julianday(?) and julianday(received_at) <= julianday(?)
    group by inbox_chat_id order by max(inbox_status<>'context' or inbox_chat_id in (select id from inbox_chats where chat_type='direct')) desc, max(received_at) desc, inbox_chat_id desc
  `).all(window.from, window.to);
  const items: ActiveInboxChat[] = [];
  for (const row of rows) {
    if (items.length >= limit) break;
    const chat = getInboxChat(db, row.inbox_chat_id);
    if (!chat || effectiveTier(db, chat) === "excluded") continue;
    const recent = listInboxChatMessages(db, chat.id, { limit: MESSAGES_PER_CHAT, newestFirst: true }).map((message) => ({
      at: message.occurred_at, is_self: message.is_self, sender: message.actor || message.sender_key, text: clip(message.content, MESSAGE_CHARS)
    }));
    const decision = listInboxDecisions(db, chat.id, 1)[0];
    items.push({
      chat_id: chat.id, label: chat.label, last_at: row.last_at, messages_in_window: row.n, recent, source: chat.source,
      ...(decision ? { latest_triage: { conclusion: decision.conclusion, reason: clip(decision.reason, REASON_CHARS) } } : {})
    });
  }
  return items;
}

function clip(text: string, chars: number): string {
  const characters = Array.from(text ?? "");
  return characters.length > chars ? `${characters.slice(0, chars).join("")}…` : characters.join("");
}
