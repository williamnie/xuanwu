import type { RunnerDatabase } from "../../db/database.ts";
import type { Issue } from "../../db/repositories/issues.ts";
import { createActionProposal, getActionProposal, type ActionProposalRecord } from "../../db/repositories/pi/actionProposals.ts";
import { recordIssueEvent } from "../../db/repositories/issueEvents.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { findInboxPerson } from "../../db/repositories/inbox/inboxPeople.ts";
import { authorizedBusinessSkills, type BusinessSkill } from "../../skills/business/skillGrants.ts";
import { planSkillRun } from "../../skills/business/skillRun.ts";
import { basePayload, replyTarget } from "../inbox/triageApplyWrites.ts";
import { readMatterView } from "../matters/matterStore.ts";
import { bt } from "../../i18n/text.ts";

const PROPOSED_EVENT = "issue.dev_delivery_followup_proposed.v1";
const DEPLOYED_EVENT = "issue.dev_delivery_followup_completed.v1";

export function isDevDeploymentSkill(skill: BusinessSkill, projectId: string): boolean {
  const marker = [skill.skill.id, skill.actions.trigger.summary].join(" ");
  return Boolean(projectId && skill.skill.project_id === projectId && skill.actions.commands.length
    && !skill.actions.issues.length && !skill.actions.replies.length
    && /deploy|release|发布|部署/i.test(marker) && /\bdev\b|开发环境/i.test(marker)
    && !/\bprod(?:uction)?\b|正式|生产/i.test(marker));
}

export function createDevDeploymentFollowup(db: RunnerDatabase, issue: Issue, matterId: number, handoffId: string, revision: string): string {
  const proposalId = `handoff-dev-deploy:${handoffId}`;
  if (getActionProposal(db, proposalId)) return proposalId;
  const intent = readMatterView(db, matterId)?.intents.find((item) => item.kind === "original" && item.requester !== "owner");
  const eventId = Number(/^external_event:(\d+)$/.exec(intent?.source_ref ?? "")?.[1]);
  if (!Number.isSafeInteger(eventId) || eventId <= 0) return "";
  const event = db.sqlite.query<{ source: string; inbox_chat_id: number; sender_key: string; actor: string }, [number]>(
    "select source,inbox_chat_id,sender_key,actor from external_events where id=? and is_self=0"
  ).get(eventId);
  if (!event || intent?.requester !== `${event.source}:${event.sender_key}`) return "";
  const chat = getInboxChat(db, event.inbox_chat_id);
  if (!chat) return "";
  const matches = authorizedBusinessSkills(db).filter((skill) => isDevDeploymentSkill(skill, issue.project_id));
  if (matches.length !== 1) return "";
  const chosen = matches[0]!;
  const params: Record<string, string> = {};
  const commit = /^(?:git:)?([0-9a-f]{7,40})(?::|$)/i.exec(revision)?.[1];
  for (const [key, setting] of Object.entries(chosen.actions.params)) {
    const values = setting.enum ?? [];
    if (/^(?:commit|revision|sha)$/.test(key) && commit) params[key] = commit;
    else if (/^(?:env|environment|stage)$/.test(key) && values.includes("dev")) params[key] = "dev";
    else if (values.length === 1) params[key] = values[0]!;
    else return "";
  }
  const refs = [`external_event:${eventId}`];
  const plan = planSkillRun(db, { skill_id: chosen.skill.id, params, chat, sender_keys: [event.sender_key],
    triage_run_id: 0, evidence_refs: refs, external_event_id: eventId });
  if (!plan.ok || plan.payload.skill_key !== chosen.skill.key) return "";
  const recipient = findInboxPerson(db, event.source, event.sender_key)?.display_name || event.actor || event.sender_key;
  const summary = bt("b.pi.issues.devDeploymentFollowup.label", { recipient });
  createActionProposal(db, {
    id: proposalId, origin: "inbox", skill_run_id: `handoff:${handoffId}`,
    source_item_ids: [`inbox_chat:${chat.id}`], evidence_refs: refs, summary, status: "proposed",
    actions: [{ type: "skill.run", requires_approval: true, risk: "high",
      payload: { ...basePayload(chat, 0, refs), ...plan.payload, project_id: issue.project_id,
        dev_delivery_followup: true, delivery_issue_id: issue.id, delivery_recipient: recipient } }]
  });
  recordIssueEvent(db, issue.id, PROPOSED_EVENT, {
    proposal_id: proposalId, handoff_id: handoffId,
    plan: devPlanIdentity(getActionProposal(db, proposalId)?.actions[0]?.payload ?? {})
  });
  return proposalId;
}

function devPlanIdentity(payload: Record<string, unknown>): string {
  const params = payload.params && typeof payload.params === "object" && !Array.isArray(payload.params)
    ? Object.entries(payload.params).sort(([left], [right]) => left.localeCompare(right)) : [];
  return JSON.stringify([payload.skill_key, payload.revision, payload.actions_digest, payload.project_id,
    payload.delivery_issue_id, payload.external_event_id, payload.inbox_chat_id, params]);
}

export function devDeploymentPlanMatches(db: RunnerDatabase, proposal: ActionProposalRecord): boolean {
  if (!proposal.id.startsWith("handoff-dev-deploy:")) return true;
  const action = proposal.actions[0];
  if (proposal.actions.length !== 1 || action?.type !== "skill.run" || action.payload.dev_delivery_followup !== true
      || typeof action.payload.delivery_issue_id !== "number") return false;
  const row = db.sqlite.query<{ plan: string }, [number, string, string]>(`
    select json_extract(payload, '$.plan') plan from issue_events where issue_id = ? and type = ?
      and json_valid(payload) and json_extract(payload, '$.proposal_id') = ? order by id desc limit 1
  `).get(action.payload.delivery_issue_id, PROPOSED_EVENT, proposal.id);
  return row?.plan === devPlanIdentity(action.payload);
}

export function devDeploymentProposal(db: RunnerDatabase, handoffId: string): ActionProposalRecord | null {
  const proposal = getActionProposal(db, `handoff-dev-deploy:${handoffId}`);
  return proposal?.status === "proposed" && proposal.actions[0]?.payload.dev_delivery_followup === true ? proposal : null;
}

export function recordDevDeploymentSuccess(db: RunnerDatabase, proposal: ActionProposalRecord): void {
  if (!proposal.id.startsWith("handoff-dev-deploy:") || proposal.status !== "approved") return;
  const action = proposal.actions[0];
  const payload = action?.payload;
  if (action?.type !== "skill.run" || action.execution_status !== "completed" || action.result?.status !== "succeeded"
      || payload?.dev_delivery_followup !== true || typeof payload.delivery_issue_id !== "number") return;
  const chat = getInboxChat(db, Number(payload.inbox_chat_id));
  if (!chat) return;
  db.transaction(() => {
    const id = `handoff-dev-regression:${proposal.id}`;
    if (getActionProposal(db, id)) return;
    const summary = bt("b.pi.issues.devDeploymentFollowup.regression", { recipient: String(payload.delivery_recipient ?? "") });
    createActionProposal(db, {
      id, origin: "inbox", summary, status: "proposed", skill_run_id: proposal.skill_run_id,
      source_item_ids: proposal.source_item_ids, evidence_refs: proposal.evidence_refs,
      actions: [{ type: "message.reply_draft", requires_approval: true, risk: "high",
        payload: { ...basePayload(chat, 0, proposal.evidence_refs), purpose: summary, reply_target: replyTarget(chat),
          draft: bt("b.pi.issues.devDeploymentFollowup.draft"), target_chat_key: chat.chat_key, target_thread_key: chat.thread_key,
          external_event_id: payload.external_event_id } }]
    });
    recordIssueEvent(db, payload.delivery_issue_id as number, DEPLOYED_EVENT, { proposal_id: proposal.id, reply_draft_id: id });
  }).immediate();
}

export function listAwaitingDevDeployment(db: RunnerDatabase, limit = 8): Array<{ id: number; title: string; project_id: string }> {
  return db.sqlite.query<{ id: number; title: string; project_id: string }, [number]>(`
    select i.id, i.title, i.project_id from issues i
    where i.status = 'done'
      and (select coalesce(max(e.id),0) from issue_events e where e.issue_id = i.id and e.type = 'handoff.prepared.v1'
        and json_array_length(json_extract(case when json_valid(e.payload) then e.payload else '{}' end, '$.handoff.changed_files')) > 0)
          > (select coalesce(max(d.id),0) from issue_events d where d.issue_id = i.id and d.type = '${DEPLOYED_EVENT}')
    order by i.updated_at desc, i.id desc limit ?
  `).all(limit);
}
