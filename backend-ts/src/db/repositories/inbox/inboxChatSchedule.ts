/**
 * TD-1 5.2–5.3：调度器对 inbox_chats 的状态写入。所有状态迁移都用条件更新，
 * 只有处于预期状态的会话才会被改动，从而防止重入与迟到回调覆盖新状态。
 */
import type { RunnerDatabase } from "../../database.ts";
import { getInboxChat, type InboxChatRecord } from "./inboxChats.ts";
import { countInboxChatEvents } from "./inboxEvents.ts";
import type { InboxChatState } from "./inboxTypes.ts";

export type InboxChatSchedulePatch = {
  state: InboxChatState;
  due_at?: string;
  pending_since?: string;
  attempts?: number;
  manual_queued?: boolean;
  last_error?: string;
};

/** 到期待领取的会话 id，按 due_at 先后。ISO 时间同格式，可按字符串比较。 */
export function listDueInboxChatIds(db: RunnerDatabase, state: "collecting" | "waiting_model", now: string, limit: number, manualOnly = false): number[] {
  if (limit <= 0) return [];
  return db.sqlite.query<{ id: number }, [string, string, number]>(
    `select id from inbox_chats where state=? and due_at<>'' and due_at<=? ${manualOnly ? "and manual_queued=1" : ""} order by due_at, id limit ?`
  ).all(state, now, limit).map((row) => row.id);
}

/**
 * 到了慢速重试时间的 failed 会话。`due_at` 为空的是旧版本留下的终态行，视为已到期。
 * 没有 manual_queued 过滤：失败时该标记已清掉，调用方只在自动分拣开启时调用。
 */
export function listRetryableFailedInboxChatIds(db: RunnerDatabase, now: string, limit: number): number[] {
  if (limit <= 0) return [];
  return db.sqlite.query<{ id: number }, [string, number]>(
    "select id from inbox_chats where state='failed' and due_at<=? order by due_at, id limit ?"
  ).all(now, limit).map((row) => row.id);
}

/** 条件迁移：仅当会话仍处于 `from` 状态时写入 patch；返回是否生效。 */
export function transitionInboxChat(
  db: RunnerDatabase, id: number, from: InboxChatState | InboxChatState[], patch: InboxChatSchedulePatch, timestamp = new Date()
): boolean {
  const states = Array.isArray(from) ? from : [from];
  const sets = ["state=?"];
  const args: (string | number)[] = [patch.state];
  if (patch.due_at !== undefined) { sets.push("due_at=?"); args.push(patch.due_at); }
  if (patch.pending_since !== undefined) { sets.push("pending_since=?"); args.push(patch.pending_since); }
  if (patch.manual_queued !== undefined) { sets.push("manual_queued=?"); args.push(Number(patch.manual_queued)); }
  if (patch.attempts !== undefined) { sets.push("attempts=?"); args.push(patch.attempts); }
  if (patch.last_error !== undefined) { sets.push("last_error=?"); args.push(patch.last_error.slice(0, 2000)); }
  const result = db.sqlite.run(
    `update inbox_chats set ${sets.join(", ")}, updated_at=? where id=? and state in (${states.map(() => "?").join(", ")})`,
    [...args, timestamp.toISOString(), id, ...states]
  );
  return Number(result.changes ?? 0) === 1;
}

/** 5.3：领取一条到期会话；`update ... where state='collecting' and due_at<=now` 防重入。 */
export function claimInboxChat(db: RunnerDatabase, id: number, now: Date): InboxChatRecord | null {
  const iso = now.toISOString();
  const result = db.sqlite.run(
    "update inbox_chats set state='triaging', updated_at=? where id=? and state='collecting' and due_at<>'' and due_at<=?",
    [iso, id, iso]
  );
  return Number(result.changes ?? 0) === 1 ? getInboxChat(db, id) : null;
}

/**
 * 5.3：启动时把残留的 triaging 改回 collecting，并把这些会话上未完成的 run 标为 failed。
 * 结论按 run 原子写入，未完成的 run 不留结论，所以重新分拣是安全的。返回修复的会话数。
 */
export function recoverTriagingInboxChats(db: RunnerDatabase, now = new Date()): number {
  return db.transaction(() => {
    const iso = now.toISOString();
    db.sqlite.run(
      `update inbox_triage_runs set status='failed', error='interrupted: service restarted during triage', updated_at=?
       where status='running' and inbox_chat_id in (select id from inbox_chats where state='triaging')`,
      [iso]
    );
    const result = db.sqlite.run(
      "update inbox_chats set state='collecting', due_at=case when due_at='' then ? else due_at end, updated_at=? where state='triaging'",
      [iso, iso]
    );
    return Number(result.changes ?? 0);
  }).immediate();
}

export type ManualTriageResult = "scheduled" | "busy" | "nothing_pending" | "not_found";

/**
 * 5.2：手动"立即分拣"，把 due_at 设为现在。failed 会话借此重新开始（重试次数清零）。
 * 正在分拣的会话不打断；没有待分拣消息时不做任何事。
 */
export function requestInboxTriageNow(db: RunnerDatabase, id: number, now = new Date()): ManualTriageResult {
  return db.transaction((): ManualTriageResult => {
    const chat = getInboxChat(db, id);
    if (!chat) return "not_found";
    if (chat.state === "triaging") return "busy";
    if (countInboxChatEvents(db, id, "pending") === 0) return "nothing_pending";
    const iso = now.toISOString();
    transitionInboxChat(db, id, chat.state, {
      state: "collecting", due_at: iso, manual_queued: true, attempts: 0, last_error: "",
      pending_since: chat.pending_since === "" ? iso : chat.pending_since
    }, now);
    return "scheduled";
  }).immediate();
}

/**
 * 手动分拣切到自动时调用：`before` 之前积压的他人消息不再分拣，改记为 context（以后分拣同会话时当历史读）。
 * 用户已点过"分拣"的会话（manual_queued）和正在分拣的会话不动。没有剩余待分拣消息的会话回到 idle。
 * 返回被归档消息涉及的会话数。
 */
export function archiveInboxBacklogBefore(db: RunnerDatabase, before: string, now = new Date()): number {
  return db.transaction(() => {
    const backlogChats = "select id from inbox_chats where manual_queued=0 and state in ('collecting', 'waiting_model', 'failed')";
    const chatIds = db.sqlite.query<{ id: number }, [string]>(
      `select distinct inbox_chat_id as id from external_events
       where inbox_status='pending' and occurred_at<? and inbox_chat_id in (${backlogChats})`
    ).all(before).map((row) => row.id);
    if (chatIds.length === 0) return 0;
    const marks = chatIds.map(() => "?").join(",");
    db.sqlite.run(
      `update external_events set inbox_status='context' where inbox_status='pending' and occurred_at<? and inbox_chat_id in (${marks})`,
      [before, ...chatIds]
    );
    const iso = now.toISOString();
    db.sqlite.run(
      `update inbox_chats set state='idle', due_at='', pending_since='', attempts=0, last_error='', updated_at=?
       where id in (${marks}) and not exists (
         select 1 from external_events e where e.inbox_chat_id=inbox_chats.id and e.inbox_status='pending' and e.is_self=0
       )`,
      [iso, ...chatIds]
    );
    // 还剩今天消息的会话：等待起点挪到最早一条剩余消息，免得按几天前的 pending_since 立即触发 max_wait。
    db.sqlite.run(
      `update inbox_chats set pending_since=coalesce((
         select min(e.occurred_at) from external_events e where e.inbox_chat_id=inbox_chats.id and e.inbox_status='pending'
       ), pending_since), updated_at=? where id in (${marks}) and state<>'idle'`,
      [iso, ...chatIds]
    );
    return chatIds.length;
  }).immediate();
}
