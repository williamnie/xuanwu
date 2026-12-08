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
    rejectActionProposal(db, proposal.id, SELF_REPLY_ACTOR, SELF_REPLY_REASON);
    createPiActionEvent(db, {
      action_id: `proposal:${proposal.id}`, actor: SELF_REPLY_ACTOR, event_type: "inbox.draft_superseded_by_self_reply",
      reason: SELF_REPLY_REASON, payload_json: JSON.stringify({ proposal_id: proposal.id, inbox_chat_id: chatId, replied_at: repliedAt })
    });
    syncMatterOnSelfReplyDraft(db, proposal.id);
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
