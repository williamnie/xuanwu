/**
 * 会话里还开着的事（待办、还没开始的工程活），以及"已经做完了"的关闭与撤销
 * （docs/design/personal-agent-experience.md 5.1"因为你的回复自动关掉的待办"）。
 *
 * - 待办：attention_inbox_items（kind=todo、status=new、schema_item.inbox_chat_id=会话）→ 关闭为 actioned；
 * - 工程活：还在 triage 的 issue（source_turn_id=inbox_chat:<id>）→ 关闭为 cancelled（没开始的才关，开始了的不动）。
 * 每次关闭在 pi_action_events 记 inbox.items_closed（action_id = closed:<uuid>），撤销按记下的原状恢复。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { createPiActionEvent, listPiActionEvents } from "../../db/repositories/pi/actions.ts";
import { updateIssue } from "../../db/repositories/issueUpdate.ts";
import { updateAttentionInboxItemStatus } from "../../db/repositories/intakeRunsInbox.ts";
import { cleanString } from "../../util/values.ts";
import { bt } from "../../i18n/text.ts";

export const ITEMS_CLOSED_EVENT = "inbox.items_closed";
export const ITEMS_REOPENED_EVENT = "inbox.items_reopened";

export type OpenItem = { ref: string; kind: "todo" | "issue"; id: number; title: string; created_at: string };
export type ClosedRecord = { undo_id: string; chat_id: number; items: OpenItem[]; why: string; by: "reply" | "tell"; at: string };

export function openChatItems(db: RunnerDatabase, chatId: number): OpenItem[] {
  const todos = db.sqlite.query<{ id: number; title: string; created_at: string }, [number]>(`
    select id, title, created_at from attention_inbox_items
    where kind='todo' and status='new' and json_extract(schema_item_json, '$.inbox_chat_id')=? order by id`).all(chatId);
  const issues = db.sqlite.query<{ id: number; title: string; created_at: string }, [string]>(
    "select id, title, created_at from issues where status='triage' and source_turn_id=? order by id"
  ).all(`inbox_chat:${chatId}`);
  return [
    ...todos.map((row) => ({ ref: `todo:${row.id}`, kind: "todo" as const, id: row.id, title: row.title, created_at: row.created_at })),
    ...issues.map((row) => ({ ref: `issue:${row.id}`, kind: "issue" as const, id: row.id, title: row.title, created_at: row.created_at }))
  ];
}

/** 关闭会话里给定的那几件（只接受这个会话里还开着的 ref）。返回撤销用的记录；一件都没关时为 null。 */
export function closeChatItems(
  db: RunnerDatabase, chatId: number, refs: string[], input: { actor: string; why: string; by: "reply" | "tell"; now?: Date }
): ClosedRecord | null {
  const now = input.now ?? new Date();
  const wanted = new Set(refs.map(cleanString));
  const items = openChatItems(db, chatId).filter((item) => wanted.has(item.ref));
  if (items.length === 0) return null;
  const record: ClosedRecord = { undo_id: `closed:${crypto.randomUUID()}`, chat_id: chatId, items, why: cleanString(input.why).slice(0, 200), by: input.by, at: now.toISOString() };
  db.transaction(() => {
    for (const item of items) {
      if (item.kind === "todo") updateAttentionInboxItemStatus(db, item.id, "actioned", now);
      else updateIssue(db, item.id, { status: "cancelled" });
    }
    createPiActionEvent(db, {
      action_id: record.undo_id, actor: cleanString(input.actor) || "operator", event_type: ITEMS_CLOSED_EVENT, reason: input.by,
      payload_json: JSON.stringify(record)
    });
  }).immediate();
  return record;
}

/** 撤销一次关闭：待办回到 new；工程活回到 triage（期间被别人动过的不动）。每次关闭只能撤销一次。 */
export function reopenChatItems(db: RunnerDatabase, undoId: unknown, actor: string, now = new Date()): { reopened: number } {
  const id = cleanString(undoId);
  const closed = /^closed:[0-9a-f-]{36}$/.test(id) ? listPiActionEvents(db, { actionId: id, eventType: ITEMS_CLOSED_EVENT })[0] : undefined;
  if (!closed) throw new Error(bt("b.pi.inbox.replyClose.1"));
  if (listPiActionEvents(db, { actionId: id, eventType: ITEMS_REOPENED_EVENT }).length) throw new Error(bt("b.pi.inbox.replyClose.2"));
  const record = JSON.parse(closed.payload_json || "{}") as ClosedRecord;
  let reopened = 0;
  db.transaction(() => {
    for (const item of record.items ?? []) {
      if (item.kind === "todo") {
        const row = db.sqlite.query<{ status: string }, [number]>("select status from attention_inbox_items where id=?").get(item.id);
        if (row?.status === "actioned") { updateAttentionInboxItemStatus(db, item.id, "new", now); reopened++; }
      } else {
        const row = db.sqlite.query<{ status: string }, [number]>("select status from issues where id=?").get(item.id);
        if (row?.status === "cancelled") { updateIssue(db, item.id, { status: "triage" }); reopened++; }
      }
    }
    createPiActionEvent(db, { action_id: id, actor: cleanString(actor) || "operator", event_type: ITEMS_REOPENED_EVENT, reason: "undo", payload_json: "{}" });
  }).immediate();
  return { reopened };
}

/** 窗口内的关闭记录（没撤销的），给"我替你处理了"用。 */
export function recentClosures(db: RunnerDatabase, from: string, limit = 10): ClosedRecord[] {
  const rows = db.sqlite.query<{ action_id: string; payload_json: string }, [string, string, string]>(`
    select action_id, payload_json from pi_action_events c where event_type=? and julianday(created_at) > julianday(?)
      and not exists (select 1 from pi_action_events r where r.action_id=c.action_id and r.event_type=?)
    order by id desc limit ${limit}`).all(ITEMS_CLOSED_EVENT, from, ITEMS_REOPENED_EVENT);
  return rows.map((row) => JSON.parse(row.payload_json) as ClosedRecord);
}
