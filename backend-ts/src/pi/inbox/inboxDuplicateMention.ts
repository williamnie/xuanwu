import type { RunnerDatabase } from "../../db/database.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { findInboxPerson, upsertInboxPerson } from "../../db/repositories/inbox/inboxPeople.ts";
import type { InboxIngestOptions } from "./inboxIngest.ts";
import { resolveInboxTier, verifyIsSelf } from "./inboxTier.ts";
import type { SourceEventLine } from "./sourceEvent.ts";
import { isSystemAccountChat } from "./systemAccounts.ts";

type DuplicateRow = {
  inbox_chat_id: number;
  inbox_status: string;
  inbox_decision_id: number;
  is_self: number;
  sender_key: string;
  actor: string;
  occurred_at: string;
};

/** 在入库事务内补齐双订阅的 @ 信号；保留首次入库的内容、身份和时间。 */
export function promoteDuplicateMention(
  db: RunnerDatabase, eventId: number, event: SourceEventLine, options: InboxIngestOptions
) {
  const row = db.sqlite.query<DuplicateRow, [number]>(
    `select inbox_chat_id, inbox_status, inbox_decision_id, is_self, sender_key, actor, occurred_at
     from external_events where id=?`
  ).get(eventId);
  const inboxChatId = row?.inbox_chat_id ?? 0;
  const unchanged = { inboxChatId, promoted: null };
  if (!row || event.hints?.mentions_self !== true || row.inbox_status !== "context" || row.inbox_decision_id !== 0
    || row.is_self || !(options.allowPending ?? options.origin !== "history")
    || verifyIsSelf(event.is_self, row.sender_key, options.selfIds ?? []).isSelf) return unchanged;

  const chat = getInboxChat(db, inboxChatId);
  if (!chat) return unchanged;
  const tier = resolveInboxTier({
    chatType: chat.chat_type,
    chatOverride: chat.tier_override,
    personOverride: findInboxPerson(db, options.source, row.sender_key)?.tier_override,
    systemAccount: isSystemAccountChat(chat.chat_type, chat.label, row.actor),
    pluginDefaults: options.pluginDefaultTiers
  });
  if (tier.tier !== "context_only") return unchanged;
  // 结论关联也检查，避免已有结论但状态列尚为 context 的消息再次分拣。
  const covered = db.sqlite.query<{ id: number }, [number, number]>(
    `select d.id from inbox_decisions d, json_each(d.event_ids_json) e
     where d.inbox_chat_id=? and e.value=? limit 1`
  ).get(inboxChatId, eventId);
  if (covered) return unchanged;

  db.sqlite.run(
    `update external_events set inbox_status='pending',
       normalized_message_json=json_set(normalized_message_json, '$.hints.mentions_self', json('true'))
     where id=?`, [eventId]
  );
  upsertInboxPerson(db, { source: options.source, person_key: row.sender_key, display_name: row.actor });
  return { inboxChatId, promoted: { chat, occurredAt: row.occurred_at } };
}
