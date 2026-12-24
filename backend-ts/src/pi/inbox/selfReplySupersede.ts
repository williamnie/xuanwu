import { recordMatterOwnerReply } from "../matters/matterOwnerProgress.ts";
/**
 * 你自己回过了，草稿就作废（docs/design/personal-agent-experience.md 5.1"我替你处理了"）。
 *
 * 本人在某个会话里发了消息：这个会话里还在等你点头、所回复的原消息比你这条早的回复草稿，以 `inbox_self_reply` 身份驳回，
 * 原因 `user_replied`。只处理回复草稿：待办、提醒、工程活是否已经做完要看你回的内容，这里不猜。
 * 比的是草稿依据的原消息时间（没有依据时用草稿创建时间）：分拣有静默等待，草稿常比你的回复建得晚。
 * 群里明显在回别人的（@ 或引用了别人），不作废这条草稿。
 * 这不是用户驳回，不影响放权的连续批准计数。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { listActionProposals, rejectActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { isInboxProposal, proposalChat } from "../actions/inboxAutonomy.ts";
import { recordHandledElsewhere, syncMatterOnSelfReplyDraft } from "../feedback/behaviorFeedback.ts";
import { repliesToSomeoneElse } from "./selfReplyAddressee.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { updateAttentionInboxItemStatus } from "../../db/repositories/intakeRunsInbox.ts";

export const SELF_REPLY_ACTOR = "inbox_self_reply";
export const SELF_REPLY_REASON = "user_replied";

export function supersedeDraftsOnSelfReply(db: RunnerDatabase, chatId: number, repliedAt: string, reply?: { content: string; actor: string }): string[] {
  const replied = Date.parse(repliedAt);
  if (!Number.isFinite(replied)) return [];
  const superseded: string[] = [];
  for (const proposal of listActionProposals(db, { status: "proposed" })) {
    if (!isInboxProposal(proposal) || proposal.actions.length !== 1 || proposal.actions[0]?.type !== "message.reply_draft") continue;
    const chat = proposalChat(db, proposal);
    if (chat?.id !== chatId || answeredAt(db, proposal.evidence_refs, proposal.created_at) >= replied) continue;
    if (reply && chat.chat_type === "group" && repliesToSomeoneElse(reply, senderNames(db, proposal.evidence_refs))) continue;
    if (reply) recordMatterOwnerReply(db, proposal.id, reply.content, repliedAt);
    syncMatterOnSelfReplyDraft(db, proposal.id, repliedAt);
    rejectActionProposal(db, proposal.id, SELF_REPLY_ACTOR, SELF_REPLY_REASON);
    createPiActionEvent(db, {
      action_id: `proposal:${proposal.id}`, actor: SELF_REPLY_ACTOR, event_type: "inbox.draft_superseded_by_self_reply",
      reason: SELF_REPLY_REASON, payload_json: JSON.stringify({ proposal_id: proposal.id, inbox_chat_id: chatId, replied_at: repliedAt })
    });
    recordHandledElsewhere(db, {
      signalKind: "self_reply_draft",
      subjectRef: `proposal:${proposal.id}`,
      inboxChatId: chatId,
      actor: SELF_REPLY_ACTOR,
      itemCreatedAt: proposal.created_at,
      actedAt: repliedAt,
      summary: proposal.summary,
      detail: {
        draft: typeof proposal.actions[0]?.payload?.draft === "string" ? proposal.actions[0].payload.draft.slice(0, 240) : "",
        actual_reply: reply?.content?.slice(0, 240) ?? ""
      }
    });
    superseded.push(proposal.id);
  }
  return superseded;
}

/**
 * 「N 条消息待复核」（分拣没给出结论：输出不合格或漏了几条）：你在这个会话里回过了，说明这几条你已经看过、处理过，
 * 卡片就收起，和回复草稿同一条规则（比原消息时间；群里明显在回别人的不算）。这是你自己处理了，不是驳回。
 */
export function closeReviewsOnSelfReply(db: RunnerDatabase, chatId: number, repliedAt: string, reply?: { content: string; actor: string }): number[] {
  const replied = Date.parse(repliedAt);
  if (!Number.isFinite(replied)) return [];
  const rows = db.sqlite.query<{ id: number; evidence_refs_json: string; created_at: string }, [number]>(`
    select id, evidence_refs_json, created_at from attention_inbox_items
    where primary_intent = 'inbox_needs_review' and status = 'new' and json_extract(schema_item_json, '$.inbox_chat_id') = ?
    order by id`).all(chatId);
  if (rows.length === 0) return [];
  const group = getInboxChat(db, chatId)?.chat_type === "group";
  const closed: number[] = [];
  for (const row of rows) {
    const refs = parseRefs(row.evidence_refs_json);
    if (answeredAt(db, refs, row.created_at) >= replied) continue;
    if (reply && group && repliesToSomeoneElse(reply, senderNames(db, refs))) continue;
    updateAttentionInboxItemStatus(db, row.id, "actioned");
    createPiActionEvent(db, {
      action_id: `attention_inbox_item:${row.id}`, actor: SELF_REPLY_ACTOR, event_type: "inbox.review_closed_by_self_reply",
      reason: SELF_REPLY_REASON, payload_json: JSON.stringify({ attention_item_id: row.id, inbox_chat_id: chatId, replied_at: repliedAt })
    });
    closed.push(row.id);
  }
  return closed;
}

/**
 * 分拣跑完后再对一次你的回复：你的回复可能正好在分拣进行中到达（2026-12-15 琳：03:17:05 你回了，
 * 03:17:06 草稿才建好），到达时还没有这张草稿 / 待复核卡，会漏掉。要在自动发送之前做。
 * 只看这一轮分拣没见过的回复（事件 id 大于 seenThroughEventId）：模型看着你的回复仍然起草的，按它的判断留着。
 */
export function reconcileLatestSelfReply(db: RunnerDatabase, chatId: number, seenThroughEventId: number): void {
  const latest = db.sqlite.query<{ occurred_at: string; content: string; actor: string }, [number, number]>(`
    select occurred_at, content, actor from external_events where inbox_chat_id = ? and is_self = 1 and id > ?
    order by julianday(occurred_at) desc, id desc limit 1`).get(chatId, seenThroughEventId);
  if (!latest) return;
  const reply = { content: latest.content, actor: latest.actor };
  supersedeDraftsOnSelfReply(db, chatId, latest.occurred_at, reply);
  closeReviewsOnSelfReply(db, chatId, latest.occurred_at, reply);
}

/** 启动时补一次：还开着的待复核卡，按各会话你最近的回复收起（这条规则上线前留下的卡片）。返回收起的张数。 */
export function closeAnsweredReviews(db: RunnerDatabase): number {
  const chats = db.sqlite.query<{ chat_id: number }, []>(`
    select distinct json_extract(schema_item_json, '$.inbox_chat_id') chat_id from attention_inbox_items
    where primary_intent = 'inbox_needs_review' and status = 'new'`).all();
  let closed = 0;
  for (const { chat_id: chatId } of chats) {
    if (!Number.isSafeInteger(chatId) || chatId <= 0) continue;
    const latest = db.sqlite.query<{ occurred_at: string; content: string; actor: string }, [number]>(`
      select occurred_at, content, actor from external_events where inbox_chat_id = ? and is_self = 1
      order by julianday(occurred_at) desc, id desc limit 1`).get(chatId);
    if (latest) closed += closeReviewsOnSelfReply(db, chatId, latest.occurred_at, { content: latest.content, actor: latest.actor }).length;
  }
  return closed;
}

function parseRefs(json: string): string[] {
  try {
    const value = JSON.parse(json);
    return Array.isArray(value) ? value.filter((ref): ref is string => typeof ref === "string") : [];
  } catch { return []; }
}

function senderNames(db: RunnerDatabase, refs: string[]): string[] {
  const ids = eventIds(refs);
  return ids.length === 0 ? [] : db.sqlite.query<{ actor: string }, number[]>(
    `select distinct actor from external_events where is_self=0 and id in (${ids.map(() => "?").join(",")})`
  ).all(...ids).map((row) => row.actor);
}

function eventIds(refs: string[]): number[] {
  return refs.map((ref) => Number(/^external_event:(\d+)$/.exec(ref)?.[1] ?? 0)).filter((id) => id > 0);
}

/** 草稿回复的原消息里最晚的一条的时间。 */
function answeredAt(db: RunnerDatabase, refs: string[], fallback: string): number {
  const ids = eventIds(refs);
  if (ids.length === 0) return Date.parse(fallback);
  const row = db.sqlite.query<{ at: string | null }, number[]>(
    `select max(occurred_at) as at from external_events where id in (${ids.map(() => "?").join(",")})`
  ).get(...ids);
  const at = Date.parse(row?.at ?? "");
  return Number.isFinite(at) ? at : Date.parse(fallback);
}
