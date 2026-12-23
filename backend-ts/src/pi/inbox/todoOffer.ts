/**
 * 「要不要记成待办」（ADR-XW-0104 §7）：主人在聊天里答应了要自己去做一件事，出一张卡问要不要记下来。
 * 点了才真的建待办；点「不用」就关掉这张卡，不再问。谁该出卡由 pi/matters/ownerPromises.ts 判断。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import type { AppCard } from "../../app/appContract.ts";
import { createContextBundle } from "../../db/repositories/contextBundles.ts";
import { createAttentionInboxItem, createIntakeRun, getAttentionInboxItem } from "../../db/repositories/intakeRuns.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { bt } from "../../i18n/text.ts";
import { redactSensitiveText } from "../../util/redact.ts";

export const TODO_OFFER_INTENT = "todo_offer";
export const TODO_FROM_OFFER_EVENT = "inbox.todo_from_offer";
const TODO_OFFER_SKILL_ID = "xw.todo-offer.v1";
const QUOTE_LIMIT = 200;

export type TodoOffer = {
  todo: string; said: string; inbox_chat_id: number; matter_id: number; event_id: number;
  resolution?: { accept: boolean; todo_id: number; actor: string; at: string };
};
export type TodoOfferInput = { todo: string; said: string; chatId: number; matterId: number; eventId: number; source: string };

/** 还在等主人回答的那些，标题就是要记的事。 */
export function openTodoOffers(db: RunnerDatabase): string[] {
  return db.sqlite.query<{ title: string }, [string]>("select title from attention_inbox_items where primary_intent=? and status='new'")
    .all(TODO_OFFER_INTENT).map((row) => row.title);
}

export function createTodoOffer(db: RunnerDatabase, input: TodoOfferInput, now: Date): number {
  const offer: TodoOffer = {
    todo: redactSensitiveText(input.todo).slice(0, 80), said: redactSensitiveText(input.said).slice(0, QUOTE_LIMIT),
    inbox_chat_id: input.chatId, matter_id: input.matterId, event_id: input.eventId
  };
  const evidence = [`external_event:${input.eventId}`];
  return db.sqlite.transaction(() => {
    const bundle = createContextBundle(db, {
      source: input.source, created_by: "system", reason: TODO_OFFER_INTENT, trigger: "schedule", event_refs: [input.eventId], evidence_refs: evidence,
      window: { from: now.toISOString(), to: now.toISOString() }, source_query: { matter_id: input.matterId }
    }, now);
    const run = createIntakeRun(db, { bundle_id: bundle.id, skill_id: TODO_OFFER_SKILL_ID, status: "succeeded" }, now);
    return createAttentionInboxItem(db, {
      source: input.source, bundle_id: bundle.id, intake_run_id: run.id, title: offer.todo, summary: offer.said, primary_intent: TODO_OFFER_INTENT,
      suggested_actions: ["todo_offer_accept", "todo_offer_decline"], confidence: 1, evidence_refs: evidence, schema_item: offer
    }, now).id;
  }).immediate();
}

export function readTodoOffer(db: RunnerDatabase, id: number): { status: string; offer: TodoOffer; source: string; bundle_id: number; evidence: string[]; updated_at: string } | null {
  const item = getAttentionInboxItem(db, id);
  if (!item || item.primary_intent !== TODO_OFFER_INTENT) return null;
  return { status: item.status, offer: item.schema_item as TodoOffer, source: item.source, bundle_id: item.bundle_id, evidence: item.evidence_refs, updated_at: item.updated_at };
}

export function todoOfferBody(db: RunnerDatabase, offer: TodoOffer): string {
  const chat = getInboxChat(db, offer.inbox_chat_id);
  return bt("b.pi.inbox.todoOffer.body", { chat: chat ? chat.label || chat.chat_key : bt("b.pi.inbox.todoOffer.someChat") });
}

/** 手机和桌宠的卡片：记下来 / 不用（沿用 inbox_decision 主题，旧客户端也能显示）。 */
export function todoOfferCard(db: RunnerDatabase, id: number): AppCard | null {
  const current = readTodoOffer(db, id);
  if (!current || current.status !== "new") return null;
  return {
    schema: "app.card.v1", id: `todo-offer:${id}`, kind: "decide", tone: "wait", label: bt("b.pi.inbox.todoOffer.label"),
    subject_ref: { type: "inbox_decision", id: `todo-offer:${id}` }, headline: current.offer.todo, body: todoOfferBody(db, current.offer),
    evidence: [{ label: bt("b.pi.inbox.todoOffer.said"), text: current.offer.said }],
    risk: "low", primary: { label: bt("b.pi.inbox.todoOffer.accept"), decision: "approve" }, secondary: [{ label: bt("b.pi.inbox.todoOffer.decline"), decision: "reject" }],
    updated_at: current.updated_at, ...(current.offer.matter_id > 0 ? { matter_id: current.offer.matter_id } : {})
  };
}

export class TodoOfferError extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = "TodoOfferError"; }
}

/** 主人的回答。只收本人的；同一张卡只能答一次，所以不会建出两条。 */
export function respondTodoOffer(db: RunnerDatabase, id: number, accept: boolean, actor: string, now = new Date()): { id: number; todo_id: number } {
  if (!actor || /^(system|pi|gate|inbox_autonomy)(:|$)/i.test(actor)) throw new TodoOfferError(403, "user required");
  return db.sqlite.transaction(() => {
    const current = readTodoOffer(db, id);
    if (!current) throw new TodoOfferError(404, bt("b.pi.inbox.todoOffer.notFound"));
    if (current.status !== "new") throw new TodoOfferError(409, bt("b.pi.inbox.todoOffer.handled"));
    const todoId = accept ? createTodo(db, id, current, actor, now) : 0;
    const offer: TodoOffer = { ...current.offer, resolution: { accept, todo_id: todoId, actor, at: now.toISOString() } };
    db.sqlite.run("update attention_inbox_items set status=?, schema_item_json=?, updated_at=? where id=?",
      [accept ? "actioned" : "ignored", JSON.stringify(offer), now.toISOString(), id]);
    createPiActionEvent(db, {
      action_id: `todo_offer:${id}`, actor, event_type: "inbox.todo_offer_response", decision: accept ? "accept" : "decline",
      payload_json: JSON.stringify({ attention_item_id: id, todo_id: todoId })
    });
    return { id, todo_id: todoId };
  }).immediate();
}

function createTodo(db: RunnerDatabase, offerId: number, current: NonNullable<ReturnType<typeof readTodoOffer>>, actor: string, now: Date): number {
  const { offer } = current;
  const run = createIntakeRun(db, { bundle_id: current.bundle_id, skill_id: TODO_OFFER_SKILL_ID, status: "succeeded", input_summary: { todo_offer_id: offerId } }, now);
  const item = createAttentionInboxItem(db, {
    kind: "todo", source: current.source, bundle_id: current.bundle_id, intake_run_id: run.id, title: offer.todo, summary: offer.said,
    primary_intent: "todo", suggested_actions: ["todo"], confidence: 1, evidence_refs: current.evidence,
    schema_item: { inbox_chat_id: offer.inbox_chat_id, matter_id: offer.matter_id, due_at: "", from_todo_offer: offerId }
  }, now);
  createPiActionEvent(db, {
    action_id: `attention_inbox_item:${item.id}`, actor, event_type: TODO_FROM_OFFER_EVENT, decision: "create",
    reason: "user accepted the offered todo", payload_json: JSON.stringify({ attention_item_id: item.id, todo_offer_id: offerId })
  });
  return item.id;
}
