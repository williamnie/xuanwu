import type { RunnerDatabase } from "../../db/database.ts";
import { listAgentSessions } from "../../db/repositories/agentSessions.ts";
import { createIssueComment, recordIssueEvent } from "../../db/repositories/issueEvents.ts";
import { createActionProposal, getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { TERMINAL_SESSION_STATES } from "../actions/actionFreshness.ts";
import { updateIssue } from "../../db/repositories/issueUpdate.ts";
import { bt } from "../../i18n/text.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { linkEntity, matterForEntity, resolveMatterId } from "../matters/matterStore.ts";
import { topicSimilarity } from "./proposalDedup.ts";
import type { TriageContextMessage } from "./triageContext.ts";

const EVENT_TYPE = "issue.inbox_followup.v1";
const SAME_CHAT_ISSUE_FOLLOWUP_WINDOW_MS = 2 * 60 * 60 * 1000;
// 与 proposalDedup.ts 同会话续报阈值（0.22）对齐，覆盖同一话题换措辞追报（如「旧视频水印未移除」vs「会员变化后的视频水印异常」）。
const SAME_CHAT_ISSUE_SIMILARITY_MIN = 0.22;

/**
 * 同会话兜底：模型未显式标 matter.ref 时，在近 2 小时内本会话已创建的活跃工单中按标题主题相似度匹配，
 * 命中后返回其 matter_id，让新消息直接作为补充证据追加到原工单，避免重复建单。
 */
export function findChatActiveIssueMatter(db: RunnerDatabase, input: {
  chatId: number; projectId: string; title: string; now?: Date;
}): number | null {
  const title = input.title.trim();
  if (!title || input.chatId <= 0) return null;
  const now = input.now ?? new Date();
  const since = new Date(now.getTime() - SAME_CHAT_ISSUE_FOLLOWUP_WINDOW_MS).toISOString();
  const rows = db.sqlite.query<{ matter_id: number; issue_id: number; title: string; project_id: string }, [number, string]>(`
    select distinct lp.matter_id, i.id as issue_id, i.title, i.project_id
    from inbox_decisions d
    join matter_links lp on lp.entity_type = 'pi_action_proposal' and lp.entity_id = d.proposal_id
    join matter_links li on li.matter_id = lp.matter_id and li.entity_type = 'issue'
    join issues i on cast(i.id as text) = li.entity_id
    where d.inbox_chat_id = ? and d.conclusion = 'triage_issue' and d.proposal_id <> ''
      and d.created_at >= ?
      and i.status in ('triage', 'todo', 'in_progress')
    order by i.updated_at desc, i.id desc
    limit 10
  `).all(input.chatId, since);
  let best: { matterId: number; score: number } | null = null;
  for (const row of rows) {
    if (input.projectId && row.project_id && input.projectId !== row.project_id) continue;
    const score = topicSimilarity(title, row.title);
    if (score >= SAME_CHAT_ISSUE_SIMILARITY_MIN && (!best || score > best.score)) {
      best = { matterId: resolveMatterId(db, row.matter_id), score };
    }
  }
  return best?.matterId ?? null;
}

export function appendInboxIssueFollowup(db: RunnerDatabase, matterId: number, projectId: string,
  eventIds: number[], segment: TriageContextMessage[],
  resume?: { issueId: number; summary: string; attempt: number }, allowQueuedUpdate = false): number | null {
  const issue = db.sqlite.query<{ id: number; description: string; status: string; started: number; attempt_count: number }, [number, string, string, number, number]>(`
    select i.id, i.description, i.status, i.attempt_count, (i.attempt_count > 0 or exists (
      select 1 from issue_runs r where r.issue_id=i.id)) as started from matter_links l join issues i on cast(i.id as text) = l.entity_id
    where l.matter_id = ? and l.entity_type = 'issue' and i.status in ('triage','todo','in_progress')
      and (? = '' or i.project_id = ?) and (? = 0 or i.id = ?)
    order by case i.status when 'todo' then 0 when 'triage' then 1 else 2 end, i.updated_at desc, i.id desc limit 1
  `).get(matterId, projectId, projectId, resume?.issueId ?? 0, resume?.issueId ?? 0);
  if (!issue) return null;
  const queued = issue.status === "todo" && issue.attempt_count > 0;
  if (queued && !allowQueuedUpdate) return null; // 需要确认的更正另出卡，不悄悄送进下一轮。
  const candidates = segment.filter((message) => eventIds.includes(message.event_id) && message.to_triage).filter((message) => {
    const owner = matterForEntity(db, "external_event", message.event_id);
    return owner === null || owner === matterId;
  });
  if (candidates.length !== eventIds.length) return null;
  const unrecorded = candidates.filter((message) => !db.sqlite.query(
    `select 1 from issue_events e, json_each(case when json_valid(e.payload) then e.payload else '{}' end, '$.event_ids') j
      where e.issue_id = ? and e.type = ? and j.value = ? limit 1`
  ).get(issue.id, EVENT_TYPE, message.event_id));
  if (!unrecorded.length) return resume ? null : issue.id;
  const body = unrecorded.map((message) => {
    const text = redactSensitiveText(message.text).replace(/\s+/g, " ").trim().slice(0, 700);
    return `> external_event:${message.event_id} — ${text}`;
  }).join("\n");
  if (issue.status !== "in_progress" && !issue.started) {
    updateIssue(db, issue.id, { description: `${issue.description.trimEnd()}\n\n## ${bt("b.pi.inbox.triageIssueFollowup.heading")}\n\n${body}` });
  }
  // 跑过的任务保留原始计划。在评论中展示补充，执行和验收按事件读取，避免把外部消息当作主人指令。
  if (resume || queued) createIssueComment(db, issue.id, { author: "agent", body: `${bt(resume ? "b.pi.inbox.triageIssueFollowup.resumed" : "b.pi.inbox.triageIssueFollowup.heading")}\n\n${body}` });
  recordIssueEvent(db, issue.id, EVENT_TYPE, {
    event_ids: unrecorded.map((message) => message.event_id), matter_id: matterId, body, during_execution: issue.status === "in_progress",
    ...(resume ? { resumed_after_attempt: resume.attempt, summary: redactSensitiveText(resume.summary).slice(0, 1200) }
      : queued ? { resumed_after_attempt: issue.attempt_count, summary: "" } : {})
  });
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
