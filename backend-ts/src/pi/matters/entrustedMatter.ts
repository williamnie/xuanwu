/**
 * ADR-XW-0104：别人发来、分拣判断可以直接查清的事（direct_task）。记成一件事，由这件事自己的会话办，和主人交代的事走同一条路。
 *
 * 发起人不是主人，所以有两条线由程序守着，不靠模型自觉：
 * - 回给对方的话只能是草稿（draftMatterReply），不会被当成事实告知自动代发（factNotice 会拦）；
 * - 要派 coding agent 动手，先出一张任务卡等主人点（proposeEntrustedIssue）；主人点过或补充过要求，就和主人自己的事一样办。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { createActionProposal, getActionProposal, rejectActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { bt } from "../../i18n/text.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { findSelfReplyForProposal, syncMatterOnSelfReplyDraft } from "../feedback/behaviorFeedback.ts";
import { basePayload, replyTarget } from "../inbox/triageApplyWrites.ts";
import {
  addMatterIntent, appendMatterEvent, createMatter, getMatter, linkEntity, matterForEntity, MatterError, mergedFamily, readMatterView, resolveMatterId, setMatterStatus,
  type MatterIntent
} from "./matterStore.ts";
import { DISPATCH_PROPOSED_EVENT, MATTER_ENTRUSTED_EVENT, REPLY_DRAFTED_EVENT } from "./matterEventKinds.ts";
import { matterSession } from "./matterSessionStore.ts";
import { matterTurnGoesOn } from "./matterTurns.ts";

export { DISPATCH_PROPOSED_EVENT, MATTER_ENTRUSTED_EVENT, REPLY_DRAFTED_EVENT };
export const ENTRUSTED_ORIGIN = "direct_task";
export const MATTER_REPLY_PROPOSAL_PREFIX = "matter-reply:";

export function entrustMatter(db: RunnerDatabase, input: {
  title: string; source: string; chatId: number; projectId: string; eventIds: number[]; now: Date
}): number {
  const refs = input.eventIds.map((id) => `external_event:${id}`);
  const existing = input.eventIds.map((id) => matterForEntity(db, "external_event", id)).find((id) => id !== null);
  const matter = existing !== undefined && existing !== null ? getMatter(db, existing) : null;
  if (matter?.status === "done" || matter?.status === "dropped") return matter.id;
  const id = matter?.id ?? createMatter(db, { title: input.title, originKind: ENTRUSTED_ORIGIN,
    originRef: refs[0], projectId: input.projectId, status: "in_progress", now: input.now }).id;
  const quotes: string[] = [];
  for (const eventId of input.eventIds) {
    const event = db.sqlite.query<{ content: string; sender_key: string }, [number, number]>(
      "select content,sender_key from external_events where id=? and inbox_chat_id=? and is_self=0"
    ).get(eventId, input.chatId);
    const owner = matterForEntity(db, "external_event", eventId);
    if (!event || (owner !== null && owner !== id)) continue;
    const ref = `external_event:${eventId}`;
    if (owner === null) linkEntity(db, { matterId: id, entityType: "external_event", entityId: eventId, role: "context", now: input.now });
    const quote = event.content.trim().slice(0, 700);
    if (!quote) continue;
    quotes.push(redactSensitiveText(quote));
    if (!matter) addMatterIntent(db, { matterId: id, kind: "original", requester: `${input.source}:${event.sender_key}`,
      rawQuote: quote, sourceText: event.content, sourceRef: ref, now: input.now });
  }
  appendMatterEvent(db, { matterId: id, kind: MATTER_ENTRUSTED_EVENT, dedupeKey: `direct_task:${refs.join(",")}`, needsDecision: true, now: input.now,
    payload: { project_id: input.projectId, title: input.title, source: input.source, chat_id: input.chatId, evidence_refs: refs, request: quotes.join("\n") } });
  return id;
}

/** 别人托的事，主人还没点过头：不能直接派 coding agent 动手。 */
export function needsOwnerGoAhead(db: RunnerDatabase, matterId: number): boolean {
  const view = readMatterView(db, matterId, 1);
  if (!view || view.origin_kind !== ENTRUSTED_ORIGIN) return false;
  return !view.intents.some((intent) => intent.requester === "owner")
    && !view.links.some((link) => link.entity_type === "issue" && link.role === "execution");
}

/** 出一张任务卡等主人点。同一件事已有没处理的任务卡时不重复出。 */
export function proposeEntrustedIssue(db: RunnerDatabase, input: {
  matterId: number; title?: string; body: string; projectId?: string; now: Date
}): { proposal_id: string; created: boolean } {
  const id = resolveMatterId(db, input.matterId);
  const view = readMatterView(db, id)!;
  for (const link of view.links) {
    if (link.entity_type !== "pi_action_proposal" || link.role !== "origin") continue;
    if (getActionProposal(db, link.entity_id)?.status === "proposed") return { proposal_id: link.entity_id, created: false };
  }
  const entrusted = view.events.find((event) => event.kind === MATTER_ENTRUSTED_EVENT)?.payload ?? {};
  const projectId = input.projectId || view.project_id;
  const refs = view.intents.map((intent) => intent.source_ref).filter(Boolean);
  const quoted = view.intents.map((intent) => redactSensitiveText(intent.raw_quote)).join("\n").split(/\r?\n/).map((line) => `> ${line}`).join("\n");
  const proposalId = `matter-issue:${id}:${crypto.randomUUID().slice(0, 8)}`;
  db.transaction(() => {
    createActionProposal(db, { id: proposalId, origin: "inbox", skill_run_id: `matter:${id}`,
      source_item_ids: [`inbox_chat:${String(entrusted.chat_id ?? "")}`], evidence_refs: refs, status: "proposed", summary: input.title?.trim() || view.title,
      actions: [{ type: "issue.create", requires_approval: true, risk: "high", payload: {
        source: entrusted.source, source_kind: "inbox", project_id: projectId, status: "triage", project_confirmation_required: !projectId,
        title: input.title?.trim() || view.title, body: [redactSensitiveText(input.body.trim()), quoted].filter(Boolean).join("\n\n")
      } }] }, input.now);
    linkEntity(db, { matterId: id, entityType: "pi_action_proposal", entityId: proposalId, role: "origin", now: input.now });
    appendMatterEvent(db, { matterId: id, kind: DISPATCH_PROPOSED_EVENT, dedupeKey: `${DISPATCH_PROPOSED_EVENT}:${proposalId}`, payload: { proposal_id: proposalId }, now: input.now });
    // 主人只是回了对方一句、事情因此对齐成结掉的，正在跑的这个回合照样可以把活派出去（回了话不等于活干完了）。
    setMatterStatus(db, id, "waiting_user", input.now, { reopen: matterTurnGoesOn(db, mergedFamily(db, id)) });
  }).immediate();
  return { proposal_id: proposalId, created: true };
}

const externalEventId = (ref: string | undefined): number => Number(/^external_event:(\d+)$/.exec(ref ?? "")?.[1] ?? 0);

/** 最初提要求的人说过的话：第一句，加上他后来在同一个会话里追加的（只算这段事项会话已经看到的，没看到的留给下一个回合）。 */
function requesterMessages(db: RunnerDatabase, matterId: number): MatterIntent[] {
  const [first, ...later] = readMatterView(db, matterId, 1)?.intents.filter((item) => item.kind === "original") ?? [];
  if (!first) return [];
  const seen = matterSession(db, matterId).seen_event_id;
  return [first, ...later.filter((item) => item.requester === first.requester && Boolean(db.sqlite.query(`
    select 1 from external_events a join external_events b on b.inbox_chat_id = a.inbox_chat_id
    where a.id = ? and b.id = ? and exists (select 1 from matter_events where dedupe_key = ? and id <= ?)
  `).get(externalEventId(first.source_ref), externalEventId(item.source_ref), `${item.source_ref}:new_message`, seen)))];
}

/** 给最初提要求的人起草回复；主人在卡片上点发送才会发出去。 */
export function draftMatterReply(db: RunnerDatabase, input: { matterId: number; text: string; actor: string; now: Date }) {
  const matterId = resolveMatterId(db, input.matterId);
  const asked = requesterMessages(db, matterId);
  const intent = asked.at(-1);
  const externalId = externalEventId(intent?.source_ref);
  const source = externalId > 0 ? db.sqlite.query<{ source: string; sender_key: string; inbox_chat_id: number }, [number]>(
    "select source,sender_key,inbox_chat_id from external_events where id = ? and is_self = 0"
  ).get(externalId) : null;
  const chat = source && `${source.source}:${source.sender_key}` === intent!.requester ? getInboxChat(db, source.inbox_chat_id) : null;
  if (!intent || !chat) throw new MatterError("this matter has no colleague's message to reply to; tell the owner with matter_deliver instead");
  // 对方追问前那句已经回过的，追问可以另起一条；还有没发的草稿时不再出第二张。
  const existing = db.sqlite.query<{ id: string }, [number, string, string]>(`
    select p.id from pi_action_proposals p, json_each(case when json_valid(p.actions_json) then p.actions_json else '[]' end) a
    where p.origin = 'inbox' and p.status in ('proposed','approved')
      and json_extract(a.value,'$.type') in ('message.reply_draft','message.reply_send')
      and json_extract(a.value,'$.payload.inbox_chat_id') = ?
      and exists (select 1 from json_each(case when json_valid(p.evidence_refs_json) then p.evidence_refs_json else '[]' end)
        where value = ? or (p.status = 'proposed' and value in (select value from json_each(?)))) limit 1
  `).get(chat.id, intent.source_ref, JSON.stringify(asked.map((item) => item.source_ref)));
  if (existing) return { drafted: false, draft_id: existing.id, reason: "a reply to this message already exists; use draft_update if it is still pending" };
  const purpose = bt("b.pi.matters.entrustedMatter.reply");
  const proposal = createActionProposal(db, {
    id: `${MATTER_REPLY_PROPOSAL_PREFIX}${matterId}:${externalId}:${crypto.randomUUID().slice(0, 8)}`, origin: "inbox", skill_run_id: `matter:${matterId}`,
    source_item_ids: [`inbox_chat:${chat.id}`], status: "proposed", summary: purpose, evidence_refs: [intent.source_ref],
    actions: [{ type: "message.reply_draft", risk: "high", requires_approval: true, payload: {
      ...basePayload(chat, 0, [intent.source_ref]), purpose, draft: redactSensitiveText(input.text.trim()).slice(0, 1200),
      reply_target: replyTarget(chat), external_event_id: externalId, target_chat_key: chat.chat_key, target_thread_key: chat.thread_key
    } }]
  }, input.now);
  linkEntity(db, { matterId, entityType: "pi_action_proposal", entityId: proposal.id, role: "draft", now: input.now });
  appendMatterEvent(db, { matterId, kind: REPLY_DRAFTED_EVENT, dedupeKey: `${REPLY_DRAFTED_EVENT}:${proposal.id}`, payload: { draft_id: proposal.id, actor: input.actor }, now: input.now });
  const { reply } = findSelfReplyForProposal(db, proposal);
  if (reply) {
    syncMatterOnSelfReplyDraft(db, proposal.id, reply.occurred_at);
    rejectActionProposal(db, proposal.id, "inbox_self_reply", "user_replied");
    return { drafted: false, draft_id: proposal.id, reason: "the owner has already replied to this person" };
  }
  return { drafted: true, draft_id: proposal.id, note: "waiting for the owner to send it" };
}
