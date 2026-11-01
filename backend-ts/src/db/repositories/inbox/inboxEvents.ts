import type { RunnerDatabase } from "../../database.ts";
import { cleanString } from "../../../util/values.ts";
import type { InboxEventOrigin, InboxEventStatus } from "./inboxTypes.ts";

/** external_events 上 Inbox 归属列的读视图（TD-1 4.3）。 */
export type InboxEventRow = {
  id: number;
  inbox_chat_id: number;
  sender_key: string;
  is_self: boolean;
  inbox_status: InboxEventStatus;
  inbox_decision_id: number;
  occurred_at: string;
  content: string;
};

export function setExternalEventInboxFields(
  db: RunnerDatabase,
  eventId: number,
  fields: { inbox_chat_id: number; sender_key: string; is_self: boolean; inbox_status: InboxEventStatus; origin?: InboxEventOrigin }
): void {
  db.sqlite.run(
    "update external_events set inbox_chat_id=?, sender_key=?, is_self=?, inbox_status=?, origin=? where id=?",
    [fields.inbox_chat_id, cleanString(fields.sender_key), fields.is_self ? 1 : 0, fields.inbox_status, fields.origin ?? "", eventId]
  );
}

/**
 * TD-2 5.4：玄武经插件 send 代发后，渠道推回的回声标 `origin = xuanwu_sent`。
 * 回声可能先于回执入库，所以拿到回执后对已入库的同 id 事件补标。返回补标条数。
 */
export function markExternalEventXuanwuSent(db: RunnerDatabase, source: string, externalId: string): number {
  const id = cleanString(externalId);
  if (id === "") return 0;
  return Number(db.sqlite.run(
    "update external_events set origin='xuanwu_sent' where source=? and dedupe_key=? and origin<>'xuanwu_sent'",
    [cleanString(source), id]
  ).changes ?? 0);
}

export function externalEventOrigin(db: RunnerDatabase, eventId: number): InboxEventOrigin {
  const origin = db.sqlite.query<{ origin: string }, [number]>("select origin from external_events where id=?").get(eventId)?.origin ?? "";
  return origin === "history" || origin === "xuanwu_sent" ? origin : "";
}

export function listInboxChatEvents(
  db: RunnerDatabase, inboxChatId: number, filter: { status?: InboxEventStatus; afterId?: number } = {}
): InboxEventRow[] {
  const where = ["inbox_chat_id=?", "id>?"];
  const args: (number | string)[] = [inboxChatId, filter.afterId ?? 0];
  if (filter.status !== undefined) { where.push("inbox_status=?"); args.push(filter.status); }
  return db.sqlite.query<Record<string, unknown>, (number | string)[]>(
    `select id, inbox_chat_id, sender_key, is_self, inbox_status, inbox_decision_id, occurred_at, content
     from external_events where ${where.join(" and ")} order by id`
  ).all(...args).map(mapInboxEvent);
}

export function countInboxChatEvents(db: RunnerDatabase, inboxChatId: number, status: InboxEventStatus): number {
  return db.sqlite.query<{ n: number }, [number, string]>(
    "select count(*) as n from external_events where inbox_chat_id=? and inbox_status=?"
  ).get(inboxChatId, status)?.n ?? 0;
}

/** 单聊里最近一位非本人发送方，用于本人消息的档位按"人"解析。 */
export function latestCounterpartSenderKey(db: RunnerDatabase, inboxChatId: number): string {
  return db.sqlite.query<{ sender_key: string }, [number]>(
    "select sender_key from external_events where inbox_chat_id=? and is_self=0 and sender_key<>'' order by id desc limit 1"
  ).get(inboxChatId)?.sender_key ?? "";
}

function mapInboxEvent(row: Record<string, unknown>): InboxEventRow {
  return {
    id: Number(row.id),
    inbox_chat_id: Number(row.inbox_chat_id ?? 0),
    sender_key: String(row.sender_key ?? ""),
    is_self: Number(row.is_self ?? 0) === 1,
    inbox_status: String(row.inbox_status ?? "") as InboxEventStatus,
    inbox_decision_id: Number(row.inbox_decision_id ?? 0),
    occurred_at: String(row.occurred_at ?? ""),
    content: String(row.content ?? "")
  };
}
