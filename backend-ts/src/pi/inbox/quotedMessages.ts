import type { RunnerDatabase } from "../../db/database.ts";
import { getInboxChatMessagesByIds, listInboxChatMessages, type InboxMessageRow } from "../../db/repositories/inbox/inboxEvents.ts";
import { message, messageLine } from "./triageContextParts.ts";
import { neutralize, type TriageContextMessage } from "./triageContext.ts";
import { bt } from "../../i18n/text.ts";

/** 只解析宿主保存的 hints；禁止跨会话或向渠道补拉历史。 */
export function quotedOriginal(db: RunnerDatabase, eventId: number): InboxMessageRow | undefined {
  const row = db.sqlite.query<{ inbox_chat_id: number; normalized_message_json: string }, [number]>(
    "select inbox_chat_id, normalized_message_json from external_events where id=?"
  ).get(eventId);
  if (!row || row.inbox_chat_id <= 0) return;
  let id: unknown;
  try { id = JSON.parse(row.normalized_message_json)?.hints?.quoted_message_id; } catch { return; }
  if (typeof id !== "string" || !id.trim()) return;
  const original = db.sqlite.query<{ id: number }, [number, string]>(
    "select id from external_events where inbox_chat_id=? and external_id=? order by id limit 1"
  ).get(row.inbox_chat_id, id);
  return original ? getInboxChatMessagesByIds(db, row.inbox_chat_id, [original.id])[0] : undefined;
}

export function quotedContext(db: RunnerDatabase, events: InboxMessageRow[], prior: TriageContextMessage[], timeZone: string) {
  const included = new Set([...prior.map(row => row.event_id), ...events.map(row => row.id)]);
  const handled = new Set<number>();
  const rows = new Map<number, InboxMessageRow>();
  for (const event of events) {
    const original = quotedOriginal(db, event.id);
    if (!original || included.has(original.id) || handled.has(original.id)) continue;
    if (handled.size === 3) break;
    handled.add(original.id);
    const before = listInboxChatMessages(db, original.inbox_chat_id, { beforeId: original.id, limit: 5, newestFirst: true });
    const after = listInboxChatMessages(db, original.inbox_chat_id, { afterId: original.id, limit: 5 });
    for (const row of [...before, original, ...after]) rows.set(row.id, row);
  }
  const messages = [...rows.values()].sort((a, b) => a.id - b.id).map(row => message(row, false, timeZone));
  const text = messages.length ? bt("b.pi.inbox.quotedMessages.1")
    + neutralize(messages.map(messageLine).join("\n")) + "\n</xuanwu-source>" : "";
  return { messages, text };
}
