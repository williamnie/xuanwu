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

/** 分拣用的消息行：在 InboxEventRow 之上带发送方显示名与来源标记。 */
export type InboxMessageRow = InboxEventRow & { actor: string; origin: InboxEventOrigin };

/**
 * 按会话读消息（TD-1 5.3 / 6.1）。`afterId` / `uptoId` 为开 / 闭区间边界，`beforeId` 为开区间上界；
 * `newestFirst` 配合 `limit` 取离边界最近的若干条，返回时仍按 id 升序。不读 dropped。
 */
export function listInboxChatMessages(
  db: RunnerDatabase,
  inboxChatId: number,
  filter: { afterId?: number; uptoId?: number; beforeId?: number; limit?: number; newestFirst?: boolean } = {}
): InboxMessageRow[] {
  const where = ["inbox_chat_id=?", "inbox_status<>'dropped'"];
  const args: number[] = [inboxChatId];
  if (filter.afterId !== undefined) { where.push("id>?"); args.push(filter.afterId); }
  if (filter.uptoId !== undefined) { where.push("id<=?"); args.push(filter.uptoId); }
  if (filter.beforeId !== undefined) { where.push("id<?"); args.push(filter.beforeId); }
  const limit = filter.limit !== undefined ? ` limit ${Math.max(0, Math.floor(filter.limit))}` : "";
  const rows = db.sqlite.query<Record<string, unknown>, number[]>(
    `select id, inbox_chat_id, sender_key, is_self, inbox_status, inbox_decision_id, occurred_at, content, actor, origin
     from external_events where ${where.join(" and ")} order by id ${filter.newestFirst ? "desc" : "asc"}${limit}`
  ).all(...args).map((row) => ({
    ...mapInboxEvent(row),
    actor: String(row.actor ?? ""),
    origin: (row.origin === "history" || row.origin === "xuanwu_sent" ? row.origin : "") as InboxEventOrigin
  }));
  return filter.newestFirst ? rows.reverse() : rows;
}

/** 会话内最大事件 id；调度器领取时以它作为本次分拣的截止点。 */
/** 会话内 id 大于 `afterId` 的第一条本人消息；传入 `afterOccurredAt` 时仅匹配发生时间不早于该时刻的消息。 */
export function firstSelfInboxMessageAfter(
  db: RunnerDatabase,
  inboxChatId: number,
  afterId: number,
  afterOccurredAt = ""
): InboxMessageRow | null {
  const cutoff = afterOccurredAt ? Date.parse(afterOccurredAt) : Number.NaN;
  if (!Number.isFinite(cutoff)) {
    return listInboxChatMessagesWhere(db, inboxChatId, "id>? and is_self=1", [afterId], 1)[0] ?? null;
  }
  const rows = listInboxChatMessagesWhere(db, inboxChatId, "id>? and is_self=1", [afterId], 50);
  return rows.find((row) => {
    const at = Date.parse(row.occurred_at);
    return Number.isFinite(at) ? at >= cutoff : true;
  }) ?? null;
}

/** 按 id 读会话内的消息（不含 dropped）。 */
export function getInboxChatMessagesByIds(db: RunnerDatabase, inboxChatId: number, ids: number[]): InboxMessageRow[] {
  const valid = ids.filter((id) => Number.isSafeInteger(id) && id > 0);
  if (valid.length === 0) return [];
  return listInboxChatMessagesWhere(db, inboxChatId, `id in (${valid.map(() => "?").join(",")})`, valid, valid.length);
}

function listInboxChatMessagesWhere(db: RunnerDatabase, inboxChatId: number, clause: string, args: number[], limit: number): InboxMessageRow[] {
  return db.sqlite.query<Record<string, unknown>, number[]>(
    `select id, inbox_chat_id, sender_key, is_self, inbox_status, inbox_decision_id, occurred_at, content, actor, origin
     from external_events where inbox_chat_id=? and inbox_status<>'dropped' and ${clause} order by id limit ${Math.max(1, Math.floor(limit))}`
  ).all(inboxChatId, ...args).map((row) => ({
    ...mapInboxEvent(row),
    actor: String(row.actor ?? ""),
    origin: (row.origin === "history" || row.origin === "xuanwu_sent" ? row.origin : "") as InboxEventOrigin
  }));
}

export function maxInboxChatEventId(db: RunnerDatabase, inboxChatId: number): number {
  return db.sqlite.query<{ id: number | null }, [number]>(
    "select max(id) as id from external_events where inbox_chat_id=?"
  ).get(inboxChatId)?.id ?? 0;
}

/** 会话内仍待分拣的最早一条他人消息的时间（用于分拣后重算 pending_since）。 */
export function earliestPendingOccurredAt(db: RunnerDatabase, inboxChatId: number): string {
  return db.sqlite.query<{ occurred_at: string | null }, [number]>(
    "select occurred_at from external_events where inbox_chat_id=? and inbox_status='pending' order by id limit 1"
  ).get(inboxChatId)?.occurred_at ?? "";
}

/** 会话内最早一条 pending 消息的 id；没有时为 0。 */
export function firstPendingInboxEventId(db: RunnerDatabase, inboxChatId: number): number {
  return db.sqlite.query<{ id: number | null }, [number]>(
    "select min(id) as id from external_events where inbox_chat_id=? and inbox_status='pending'"
  ).get(inboxChatId)?.id ?? 0;
}

/**
 * TD-1 3.2「立即分拣最近 N 条」：档位不回溯，用户显式要求时把会话最近 N 条消息里
 * 只作上下文（context）、尚未被结论覆盖的他人消息改回 pending。本人消息永远不会成为分拣对象。返回改动条数。
 */
export function reopenRecentInboxContextEvents(db: RunnerDatabase, inboxChatId: number, recent: number): number {
  const limit = Math.max(0, Math.floor(recent));
  if (limit === 0) return 0;
  return Number(db.sqlite.run(
    `update external_events set inbox_status='pending'
     where id in (
       select id from external_events where inbox_chat_id=? and inbox_status<>'dropped' order by id desc limit ?
     ) and inbox_status='context' and is_self=0 and inbox_decision_id=0`,
    [inboxChatId, limit]
  ).changes ?? 0);
}

/** 会话里出现过的非本人发送方 key（去重，按首次出现）。 */
export function listInboxChatSenderKeys(db: RunnerDatabase, inboxChatId: number): string[] {
  return db.sqlite.query<{ sender_key: string }, [number]>(
    `select sender_key from external_events where inbox_chat_id=? and is_self=0 and sender_key<>''
     group by sender_key order by min(id)`
  ).all(inboxChatId).map((row) => row.sender_key);
}

/**
 * 本人 ID 设置后的回填（TD-2 9.3 补充）：插件此前没配本人 ID 时，用户自己发的消息被当成他人消息入库。
 * 把该来源里发送方属于 selfIds 的事件改为本人：is_self=1；还在 pending 的改为 context（不再等分拣，已出结论的不动）。
 * 同时清掉这些 key 在 inbox_people 里的行（本人不是联系人），并修正受影响会话的 last_self_at；
 * 会话因此没有 pending 时退回 idle。返回改动的事件数与会话 id。
 */
export function reclassifySelfEvents(
  db: RunnerDatabase, source: string, selfIds: readonly string[], timestamp = new Date()
): { events: number; chatIds: number[] } {
  const ids = [...new Set(selfIds.map((id) => cleanString(id)).filter(Boolean))];
  const cleanSource = cleanString(source);
  if (ids.length === 0 || cleanSource === "") return { events: 0, chatIds: [] };
  const marks = ids.map(() => "?").join(",");
  return db.transaction(() => {
    const chatIds = db.sqlite.query<{ inbox_chat_id: number }, string[]>(
      `select distinct inbox_chat_id from external_events
       where source=? and inbox_chat_id>0 and is_self=0 and sender_key in (${marks})`
    ).all(cleanSource, ...ids).map((row) => Number(row.inbox_chat_id));
    const changed = Number(db.sqlite.run(
      `update external_events set is_self=1, inbox_status=case when inbox_status='pending' then 'context' else inbox_status end
       where source=? and inbox_chat_id>0 and is_self=0 and sender_key in (${marks})`,
      [cleanSource, ...ids]
    ).changes ?? 0);
    db.sqlite.run(`delete from inbox_people where source=? and person_key in (${marks})`, [cleanSource, ...ids]);
    const now = timestamp.toISOString();
    for (const chatId of chatIds) {
      const lastSelf = db.sqlite.query<{ at: string | null }, [number]>(
        "select max(occurred_at) as at from external_events where inbox_chat_id=? and is_self=1"
      ).get(chatId)?.at ?? "";
      const pending = countInboxChatEvents(db, chatId, "pending");
      db.sqlite.run(
        `update inbox_chats set last_self_at=case when ?>last_self_at then ? else last_self_at end,
           state=case when ?=0 and state='collecting' then 'idle' else state end,
           pending_since=case when ?=0 and state='collecting' then '' else pending_since end,
           due_at=case when ?=0 and state='collecting' then '' else due_at end,
           updated_at=? where id=?`,
        [lastSelf, lastSelf, pending, pending, pending, now, chatId]
      );
    }
    return { events: changed, chatIds };
  }).immediate();
}

export type SelfIdCandidate = {
  sender_key: string;
  name: string;
  /** 出现在多少个不同的单聊里：单聊只有两方，本人出现在自己回过的每一个单聊里，别人只出现在和本人的那一个 */
  direct_chats: number;
  chats: number;
  messages: number;
  last_at: string;
  /** 明显多于第二名时为 true，页面标"推荐" */
  likely: boolean;
};

/**
 * 本人 ID 的自动识别（用户很难自己找到 openDingtalkId）：按"出现在几个不同单聊里"给候选排序，由用户选。
 * 只是建议，不会自动写入设置。没发过消息时没有候选。
 */
export function listSelfIdCandidates(db: RunnerDatabase, source: string, limit = 5): SelfIdCandidate[] {
  const rows = db.sqlite.query<Record<string, unknown>, [string]>(
    `select e.sender_key as sender_key,
       count(distinct case when c.chat_type='direct' then e.inbox_chat_id end) as direct_chats,
       count(distinct e.inbox_chat_id) as chats,
       count(*) as messages,
       max(e.occurred_at) as last_at,
       (select e2.actor from external_events e2 where e2.source=e.source and e2.sender_key=e.sender_key and e2.actor<>''
         order by e2.id desc limit 1) as name
     from external_events e join inbox_chats c on c.id=e.inbox_chat_id
     where e.source=? and e.inbox_chat_id>0 and e.sender_key<>''
     group by e.sender_key
     having direct_chats >= 2
     order by direct_chats desc, chats desc, messages desc
     limit 20`
  ).all(cleanString(source));
  const candidates = rows.slice(0, limit).map((row) => ({
    sender_key: String(row.sender_key ?? ""),
    name: String(row.name ?? "") || String(row.sender_key ?? ""),
    direct_chats: Number(row.direct_chats ?? 0),
    chats: Number(row.chats ?? 0),
    messages: Number(row.messages ?? 0),
    last_at: String(row.last_at ?? ""),
    likely: false
  }));
  const [first, second] = candidates;
  if (first && (!second || first.direct_chats >= second.direct_chats * 2)) first.likely = true;
  return candidates;
}
