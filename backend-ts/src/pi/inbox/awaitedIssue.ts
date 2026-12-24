import type { RunnerDatabase } from "../../db/database.ts";
import { enqueueIssue } from "../../db/repositories/issueActions.ts";
import { getIssue, listIssueRuns, type Issue } from "../../db/repositories/issues.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { matchingAutonomyRules } from "../../db/repositories/pi/autonomyRules.ts";
import { markStandingUsed } from "../../db/repositories/pi/standingInstructions.ts";
import { isManualWork } from "../../domain/work/manualWork.ts";
import { countInboxAutoRunsToday, INBOX_AUTONOMY_AUTO_EXECUTED_EVENT, isInboxAutonomySensitive } from "../actions/inboxAutonomy.ts";
import { readInboxAutonomySettings } from "../actions/inboxAutonomySettings.ts";
import { ownWorkOn } from "../backstop/openMatters.ts";
import { ownerStopped, resolveMatterId } from "../matters/matterStore.ts";
import { isAwaitedArrival } from "../matters/matterWaiting.ts";
import { actionFamily } from "../precedents/actionFamily.ts";
import { EXPLICIT_OTHER, decisionFamily } from "../precedents/precedentCheck.ts";
import type { StandingMatch } from "../precedents/standingMatch.ts";
import type { PlannedDecision } from "./triageApply.ts";
import type { TriageContextMessage } from "./triageContext.ts";
import { appendInboxIssueFollowup } from "./triageIssueFollowup.ts";

export type ResumedIssue = { issueId: number; projectId: string; matterId: number; eventId: number };

type AwaitedIssue = { matterId: number; issue: Issue };

export function awaitedIssue(db: RunnerDatabase, id: number, ids: number[]): AwaitedIssue | null {
  const matterId = resolveMatterId(db, id);
  if (!ids.length || !ids.every(eventId => isAwaitedArrival(db, matterId, eventId)) || ownerStopped(db, matterId)) return null;
  // 只认这件事唯一有效的执行任务，不用最近六小时同类任务推断，也不能唤醒未获准开工的草稿。
  const links = db.sqlite.query<{ id: number }, [number]>(`
    select i.id from matter_links l join issues i on i.id=cast(l.entity_id as integer)
    where l.matter_id=? and l.entity_type='issue' and l.role='execution' and l.stale_at=''
      and i.status in ('triage','todo','in_progress') limit 2
  `).all(matterId);
  if (links.length !== 1) return null;
  const issue = getIssue(db, links[0]!.id);
  if (!issue || issue.status !== "triage" || issue.attempt_count < 1) return null;
  return { matterId, issue };
}

/** 同一批材料被模型拆成几条工程结论时，第一条不能提前结束等待、让后几条再触发建单。 */
export function groupAwaitedReplies(db: RunnerDatabase, decisions: PlannedDecision[]): PlannedDecision[] {
  const grouped: PlannedDecision[] = [];
  for (const item of decisions) {
    const previous = item.matter_id && item.conclusion === "triage_issue" && !item.related_session
      ? grouped.find(candidate => candidate.matter_id === item.matter_id && candidate.conclusion === "triage_issue"
        && !candidate.related_session && candidate.issue?.project_id === item.issue?.project_id)
      : undefined;
    if (!previous?.issue || !item.issue || !awaitedIssue(db, item.matter_id!, [...previous.event_ids, ...item.event_ids])) {
      grouped.push(item);
      continue;
    }
    previous.refs.push(...item.refs);
    previous.event_ids.push(...item.event_ids);
    previous.memories.push(...item.memories);
    previous.withdraw = [...(previous.withdraw ?? []), ...(item.withdraw ?? [])];
    previous.issue.body = [previous.issue.body, item.issue.body].join("\n");
    previous.issue.project_confidence = Math.min(previous.issue.project_confidence, item.issue.project_confidence);
    if (item.risk === "high" || decisionFamily(item) === "deploy_prod") previous.risk = "high";
  }
  return grouped;
}

/** 在挂消息（会结束等待）和按惯例新建任务之前，核对是否可以续办原单。与分拣共用写事务。 */
export function resumeAwaitedIssue(db: RunnerDatabase, input: AwaitedIssue & {
  decision: PlannedDecision; segment: TriageContextMessage[]; now: Date; standing?: StandingMatch;
  chat: { id: number; source: string };
}): ResumedIssue | null {
  const { decision, segment, now, standing, matterId, issue, chat } = input;
  if (decision.conclusion !== "triage_issue" || decision.risk !== "low" || decision.related_session || standing?.hold
    || isManualWork(issue) || issue.project_id !== decision.issue?.project_id
    || (standing?.instruction.project_id && standing.instruction.project_id !== issue.project_id)) return null;
  const original = actionFamily(issue.title);
  const next = decisionFamily(decision);
  if (original === "deploy_prod" || next === "deploy_prod" || (next === "deploy_dev" && original !== "deploy_dev" && original !== "other")) return null;
  const runs = listIssueRuns(db, issue.id);
  if (runs.some(run => !run.ended_at) || runs.at(-1)?.status !== "triage") return null;
  const ids = decision.event_ids;
  const messages = segment.filter(message => ids.includes(message.event_id));
  const settings = readInboxAutonomySettings(db);
  if (!settings.enabled || !messages.length || messages.some(message => EXPLICIT_OTHER.test(message.text))
    || isInboxAutonomySensitive(...messages.map(message => message.text))
    || (settings.daily_cap !== null && countInboxAutoRunsToday(db, settings.time_zone, now) >= settings.daily_cap)) return null;
  const rules = matchingAutonomyRules(db, {
    source: chat.source, chat_id: chat.id, person_key: messages[0]!.sender_key, action_type: "issue.create"
  });
  const ordered = [rules.chat, rules.person, rules.source];
  if (ordered.some(rule => rule?.mode === "deny") || (!standing && ordered.find(rule => rule?.updated_by)?.mode === "ask")) return null;

  if (ownWorkOn(db, { ref: `issue:${issue.id}`, title: decision.issue.title, chat_id: chat.id,
    who: messages[0]?.sender_name ?? "", event_ids: ids, created_at: now.toISOString() }, now)) return null;

  const added = appendInboxIssueFollowup(db, matterId, issue.project_id, ids, segment,
    { issueId: issue.id, summary: decision.issue.body || decision.reason, attempt: issue.attempt_count });
  if (!added) return null;
  enqueueIssue(db, issue.id);
  createPiActionEvent(db, {
    action_id: `inbox_resume:${issue.id}:${ids[0]}`, actor: standing ? `standing:${standing.instruction.id}` : "inbox_autonomy",
    issue_id: issue.id, project_id: issue.project_id, event_type: INBOX_AUTONOMY_AUTO_EXECUTED_EVENT,
    decision: "resume", reason: "awaited_reply", payload_json: JSON.stringify({ matter_id: matterId, event_ids: ids })
  });
  if (standing) markStandingUsed(db, standing.instruction.id, now);
  return { issueId: issue.id, projectId: issue.project_id, matterId, eventId: ids[0]! };
}
