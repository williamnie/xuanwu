import type { RunnerDatabase } from "../../db/database.ts";
import { createActionProposal, getActionProposal, rejectActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { bt } from "../../i18n/text.ts";
import { findSelfReplyForProposal } from "../feedback/behaviorFeedback.ts";
import { basePayload, replyTarget } from "../inbox/triageApplyWrites.ts";
import { linkEntity, readMatterView, type MatterEvent } from "./matterStore.ts";

export function draftDirectTaskReply(db: RunnerDatabase, event: MatterEvent, summary: string, evidence: string[], now: Date): void {
  const id = `direct-task-reply:${event.id}`;
  if (getActionProposal(db, id)) return;
  const intent = readMatterView(db, event.matter_id)?.intents.find((item) => item.kind === "original");
  if (!intent || intent.requester === "owner") return;
  const externalId = Number(/^external_event:(\d+)$/.exec(intent.source_ref)?.[1]);
  if (!Number.isSafeInteger(externalId) || externalId <= 0) return;
  const source = db.sqlite.query<{ source: string; sender_key: string; inbox_chat_id: number }, [number]>(
    "select source,sender_key,inbox_chat_id from external_events where id = ? and is_self = 0"
  ).get(externalId);
  if (!source || `${source.source}:${source.sender_key}` !== intent.requester) return;
  const chat = getInboxChat(db, source.inbox_chat_id);
  if (!chat) return;
  const existing = db.sqlite.query(`
    select 1 from pi_action_proposals p, json_each(case when json_valid(p.actions_json) then p.actions_json else '[]' end) a
    where p.origin = 'inbox' and p.status in ('proposed','approved')
      and json_extract(a.value,'$.type') in ('message.reply_draft','message.reply_send')
      and json_extract(a.value,'$.payload.inbox_chat_id') = ?
      and exists (select 1 from json_each(case when json_valid(p.evidence_refs_json) then p.evidence_refs_json else '[]' end)
        where value = ?) limit 1
  `).get(chat.id, intent.source_ref);
  if (existing) return;
  const purpose = bt("b.pi.matters.directTask.reply");
  const proposal = createActionProposal(db, {
    id, origin: "inbox", skill_run_id: `matter:${event.matter_id}`, source_item_ids: [`inbox_chat:${chat.id}`],
    status: "proposed", summary: purpose, evidence_refs: [intent.source_ref],
    actions: [{ type: "message.reply_draft", risk: "high", requires_approval: true, payload: {
      ...basePayload(chat, 0, [intent.source_ref]), purpose, draft: `${summary}\n${evidence.join(" · ")}`.slice(0, 1200),
      reply_target: replyTarget(chat), external_event_id: externalId, target_chat_key: chat.chat_key, target_thread_key: chat.thread_key
    } }]
  }, now);
  linkEntity(db, { matterId: event.matter_id, entityType: "pi_action_proposal", entityId: proposal.id, role: "draft", now });
  if (findSelfReplyForProposal(db, proposal).reply) rejectActionProposal(db, proposal.id, "inbox_self_reply", "user_replied");
}
