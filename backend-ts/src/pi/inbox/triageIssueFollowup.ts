import type { RunnerDatabase } from "../../db/database.ts";
import { listAgentSessions } from "../../db/repositories/agentSessions.ts";
import { recordIssueEvent } from "../../db/repositories/issueEvents.ts";
import { createActionProposal, getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { TERMINAL_SESSION_STATES } from "../actions/actionFreshness.ts";
import { updateIssue } from "../../db/repositories/issueUpdate.ts";
import { bt } from "../../i18n/text.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { linkEntity, matterForEntity } from "../matters/matterStore.ts";
import type { TriageContextMessage } from "./triageContext.ts";

const EVENT_TYPE = "issue.inbox_followup.v1";

export function appendInboxIssueFollowup(db: RunnerDatabase, matterId: number, projectId: string,
  eventIds: number[], segment: TriageContextMessage[]): number | null {
  const issue = db.sqlite.query<{ id: number; description: string; status: string }, [number, string, string]>(`
    select i.id, i.description, i.status from matter_links l join issues i on cast(i.id as text) = l.entity_id
    where l.matter_id = ? and l.entity_type = 'issue' and i.status in ('triage','todo','in_progress')
      and (? = '' or i.project_id = ?)
    order by case i.status when 'todo' then 0 when 'triage' then 1 else 2 end, i.updated_at desc, i.id desc limit 1
  `).get(matterId, projectId, projectId);
  if (!issue) return null;
  const candidates = segment.filter((message) => eventIds.includes(message.event_id) && message.to_triage).filter((message) => {
    const owner = matterForEntity(db, "external_event", message.event_id);
    return owner === null || owner === matterId;
  });
  if (candidates.length !== eventIds.length) return null;
  const unrecorded = candidates.filter((message) => !db.sqlite.query(
    `select 1 from issue_events e, json_each(case when json_valid(e.payload) then e.payload else '{}' end, '$.event_ids') j
      where e.issue_id = ? and e.type = ? and j.value = ? limit 1`
  ).get(issue.id, EVENT_TYPE, message.event_id));
  if (!unrecorded.length) return issue.id;
  const body = unrecorded.map((message) => {
    const text = redactSensitiveText(message.text).replace(/\s+/g, " ").trim().slice(0, 700);
    return `> external_event:${message.event_id} — ${text}`;
  }).join("\n");
  if (issue.status !== "in_progress") {
    updateIssue(db, issue.id, { description: `${issue.description.trimEnd()}\n\n## ${bt("b.pi.inbox.triageIssueFollowup.heading")}\n\n${body}` });
  }
  recordIssueEvent(db, issue.id, EVENT_TYPE, { event_ids: unrecorded.map((message) => message.event_id), matter_id: matterId, body, during_execution: issue.status === "in_progress" });
  if (issue.status === "in_progress") proposeSteerRunningIssue(db, issue.id, matterId, unrecorded, body);
  return issue.id;
}

/**
 * 执行中收到的补充改不了描述，正在跑的 agent 看不到。出一张待主人确认的卡，批准后作为补充消息发进正在执行的会话。
 * 同事原话是外部内容，不能未经主人确认就注入执行会话。
 */
function proposeSteerRunningIssue(db: RunnerDatabase, issueId: number, matterId: number,
  messages: TriageContextMessage[], body: string): void {
  const session = listAgentSessions(db, { issueId, limit: 5 })
    .find((item) => !TERMINAL_SESSION_STATES.has(item.status.trim().toLowerCase()) && item.provider_session_id);
  if (!session) return;
  const id = `issue-followup-steer:${issueId}:${messages.map((message) => message.event_id).join("-")}`;
  if (getActionProposal(db, id)) return;
  const sender = messages.find((message) => message.sender_name)?.sender_name || bt("b.pi.inbox.triageIssueFollowup.someone");
  const chatRef = messages[0]?.ref ?? "";
  const chat = db.sqlite.query<{ inbox_chat_id: number }, [number]>("select inbox_chat_id from external_events where id = ?")
    .get(messages[0]?.event_id ?? 0)?.inbox_chat_id;
  createActionProposal(db, {
    id, origin: "inbox", skill_run_id: `matter:${matterId}`, source_item_ids: [chat ? `inbox_chat:${chat}` : `matter:${matterId}`],
    evidence_refs: messages.map((message) => `external_event:${message.event_id}`),
    summary: bt("b.pi.inbox.triageIssueFollowup.steerTitle", { sender, id: issueId }), status: "proposed",
    actions: [{ type: "session.steer", requires_approval: true, risk: "high", summary: body, payload: {
      // 只锁目标会话，不锁它的进度：执行中的会话每轮都会更新，锁进度会让主人稍后批准时必然判过期。
      expected_state: { session: { session_key: session.session_key, provider: session.provider,
        provider_session_id: session.provider_session_id, project_id: session.project_id } },
      issue_id: issueId, project_id: session.project_id, provider: session.provider,
      provider_session_id: session.provider_session_id, session_key: session.session_key,
      prompt: `${bt("b.pi.inbox.triageIssueFollowup.steerPrompt", { sender })}\n${body}`,
      ...(chatRef ? { source_ref: chatRef } : {})
    } }]
  });
  linkEntity(db, { matterId, entityType: "pi_action_proposal", entityId: id, role: "context" });
}
