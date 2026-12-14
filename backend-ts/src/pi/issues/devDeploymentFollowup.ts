import type { RunnerDatabase } from "../../db/database.ts";
import { getIssue, type Issue } from "../../db/repositories/issues.ts";
import { getStoredHandoff } from "../../db/repositories/handoffs.ts";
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

const DEV_DEPLOYMENT_WORDS = /(?:部署|发布|deploy|release).{0,28}(?:\bdev\b|开发环境)|(?:\bdev\b|开发环境).{0,28}(?:部署|发布|deploy|release)/i;

export function isDevDeploymentSkill(skill: BusinessSkill, projectId: string): boolean {
  const projects = [skill.skill.project_id, ...skill.actions.issues.map((issue) => issue.project)].filter(Boolean);
  const name = skill.skill.id;
  const marker = [name, skill.actions.trigger.summary].join(" ");
  return Boolean(projectId && projects.length && projects.every((project) => project === projectId)
    && (skill.actions.commands.length || skill.actions.issues.length)
    && DEV_DEPLOYMENT_WORDS.test(marker)
    && !/\bprod(?:uction)?\b|正式|生产/i.test(name));
}

export function hasRecentDevDeployment(db: RunnerDatabase, projectId: string, now = new Date()): boolean {
  const since = new Date(now.getTime() - 60 * 86_400_000).toISOString();
  return db.sqlite.query<{ text: string }, [string, string]>(`
    select i.title || ' ' || coalesce((
      select json_extract(e.payload, '$.handoff.summary') from issue_events e where e.issue_id = i.id
        and e.type in ('handoff.prepared.v1','handoff.delivery_completed.v1')
        and json_valid(e.payload) order by e.id desc limit 1
    ), '') text
    from issues i where i.project_id = ? and i.status = 'done' and i.updated_at >= ?
    order by i.updated_at desc limit 240
  `).all(projectId, since).some((row) => DEV_DEPLOYMENT_WORDS.test(row.text) && !/先别|暂不|无需|不要部署/.test(row.text));
}

function devSkillPlan(db: RunnerDatabase, input: {
  projectId: string; commit?: string; branch?: string; chat: { id: number; source: string }; sender: string; refs: string[]; eventId: number;
}): Record<string, unknown> | null {
  const matches = authorizedBusinessSkills(db).filter((skill) => isDevDeploymentSkill(skill, input.projectId));
  if (matches.length !== 1) return null;
  const chosen = matches[0]!;
  const params: Record<string, string> = {};
  for (const [key, setting] of Object.entries(chosen.actions.params)) {
    const values = setting.enum ?? [];
    if (/^(?:commit|revision|sha)$/.test(key) && input.commit) params[key] = input.commit;
    else if (key === "branch" && input.branch) params[key] = input.branch;
    else if (/^(?:env|environment|stage)$/.test(key) && values.includes("dev")) params[key] = "dev";
    else if (values.length === 1) params[key] = values[0]!;
    else return null;
  }
  const plan = planSkillRun(db, { skill_id: chosen.skill.id, params, chat: input.chat, sender_keys: [input.sender],
    triage_run_id: 0, evidence_refs: input.refs, external_event_id: input.eventId });
  return plan.ok && plan.payload.skill_key === chosen.skill.key ? plan.payload : null;
}

export function createDevDeploymentFollowup(db: RunnerDatabase, issue: Issue, matterId: number, handoffId: string, revision: string): string {
  const proposalId = `handoff-dev-deploy:${handoffId}`;
  if (getActionProposal(db, proposalId)) return proposalId;
  // 任务本身就是部署到 Dev 的，做完不再提议「再部署到 Dev」（12-14 #1282）；与 listAwaitingDevDeployment 同一判断。
  if (DEV_DEPLOYMENT_WORDS.test(issue.title) || DEV_DEPLOYMENT_WORDS.test(issue.description)) return "";
  const intent = readMatterView(db, matterId)?.intents.find((item) => item.kind === "original" && item.requester !== "owner");
  const eventId = Number(/^external_event:(\d+)$/.exec(intent?.source_ref ?? "")?.[1]);
  if (!Number.isSafeInteger(eventId) || eventId <= 0) return "";
  const event = db.sqlite.query<{ source: string; inbox_chat_id: number; sender_key: string; actor: string }, [number]>(
    "select source,inbox_chat_id,sender_key,actor from external_events where id=? and is_self=0"
  ).get(eventId);
  if (!event || intent?.requester !== `${event.source}:${event.sender_key}`) return "";
  const chat = getInboxChat(db, event.inbox_chat_id);
  if (!chat) return "";
  const delivery = getStoredHandoff(db, handoffId)?.handoff.delivery;
  const branch = delivery && "branch_ref" in delivery ? delivery.branch_ref : undefined;
  const commit = /^(?:git:)?([0-9a-f]{7,40})(?::|$)/i.exec(revision)?.[1];
  const refs = [`external_event:${eventId}`];
  const plan = devSkillPlan(db, { projectId: issue.project_id, branch, commit, chat, sender: event.sender_key, refs, eventId });
  if (!plan && (!commit || !hasRecentDevDeployment(db, issue.project_id))) return "";
  const recipient = findInboxPerson(db, event.source, event.sender_key)?.display_name || event.actor || event.sender_key;
  const summary = plan ? bt("b.pi.issues.devDeploymentFollowup.label", { recipient })
    : bt("b.pi.issues.devDeploymentFollowup.issueTitle", { id: issue.id });
  const actionType = plan ? "skill.run" : "issue.create";
  const actionPayload = plan ?? {
    title: summary, status: "triage", project_confirmation_required: false,
    body: bt("b.pi.issues.devDeploymentFollowup.issueBody", {
      id: issue.id, commit: commit!, branch: branch ? ` · branch ${branch}` : ""
    })
  };
  createActionProposal(db, {
    id: proposalId, origin: "inbox", skill_run_id: `handoff:${handoffId}`,
    source_item_ids: [`inbox_chat:${chat.id}`], evidence_refs: refs, summary, status: "proposed",
    actions: [{ type: actionType, requires_approval: true, risk: "high",
      payload: { ...basePayload(chat, 0, refs), ...actionPayload, project_id: issue.project_id, external_event_id: eventId,
        dev_delivery_followup: true, delivery_issue_id: issue.id, delivery_recipient: recipient } }]
  });
  recordIssueEvent(db, issue.id, PROPOSED_EVENT, {
    proposal_id: proposalId, handoff_id: handoffId,
    plan: devPlanIdentity(actionType, getActionProposal(db, proposalId)?.actions[0]?.payload ?? {})
  });
  return proposalId;
}

function devPlanIdentity(type: string, payload: Record<string, unknown>): string {
  if (type === "issue.create") {
    // 执行器优先读取 description，其次才是 body。计划比对应使用相同优先级。
    const description = typeof payload.description === "string" ? payload.description.trim() : "";
    return JSON.stringify([type, payload.title, description || payload.body, payload.status,
      payload.project_id, payload.delivery_issue_id, payload.external_event_id, payload.inbox_chat_id]);
  }
  const params = payload.params && typeof payload.params === "object" && !Array.isArray(payload.params)
    ? Object.entries(payload.params).sort(([left], [right]) => left.localeCompare(right)) : [];
  return JSON.stringify([type, payload.skill_key, payload.revision, payload.actions_digest, payload.project_id,
    payload.delivery_issue_id, payload.external_event_id, payload.inbox_chat_id, params]);
}

export function devDeploymentPlanMatches(db: RunnerDatabase, proposal: ActionProposalRecord): boolean {
  if (!proposal.id.startsWith("handoff-dev-deploy:")) return true;
  const action = proposal.actions[0];
  if (proposal.actions.length !== 1 || !action || !["skill.run", "issue.create"].includes(action.type) || action.payload.dev_delivery_followup !== true
      || typeof action.payload.delivery_issue_id !== "number") return false;
  const row = db.sqlite.query<{ plan: string }, [number, string, string]>(`
    select json_extract(payload, '$.plan') plan from issue_events where issue_id = ? and type = ?
      and json_valid(payload) and json_extract(payload, '$.proposal_id') = ? order by id desc limit 1
  `).get(action.payload.delivery_issue_id, PROPOSED_EVENT, proposal.id);
  return row?.plan === devPlanIdentity(action.type, action.payload);
}

export function devDeploymentProposal(db: RunnerDatabase, handoffId: string): ActionProposalRecord | null {
  const proposal = getActionProposal(db, `handoff-dev-deploy:${handoffId}`);
  return proposal?.status === "proposed" && proposal.actions[0]?.payload.dev_delivery_followup === true ? proposal : null;
}

function deploymentIssueIds(proposal: ActionProposalRecord): number[] {
  const action = proposal.actions[0];
  if (!action || action.execution_status !== "completed") return [];
  if (action.type === "issue.create") return typeof action.result?.id === "number" ? [action.result.id] : [];
  const issued = action.result?.issues;
  return Array.isArray(issued) ? issued.flatMap((item) => typeof item?.issue_id === "number" ? [item.issue_id] : []) : [];
}

export function recordDevDeploymentIssueSuccess(db: RunnerDatabase, issueId: number): boolean {
  const rows = db.sqlite.query<{ id: string }, []>(`
    select id from pi_action_proposals where id like 'handoff-dev-deploy:%' and status = 'approved'
  `).all();
  for (const row of rows) {
    const proposal = getActionProposal(db, row.id);
    if (!proposal) continue;
    const ids = deploymentIssueIds(proposal);
    if (!ids.includes(issueId)) continue;
    if (ids.every((id) => getIssue(db, id)?.status === "done")) finishDevDeployment(db, proposal);
    return true;
  }
  return false;
}

export function recordDevDeploymentSuccess(db: RunnerDatabase, proposal: ActionProposalRecord): void {
  const action = proposal.actions[0];
  if (action?.type === "skill.run" && action.execution_status === "completed" && action.result?.status === "succeeded"
      && deploymentIssueIds(proposal).length === 0) finishDevDeployment(db, proposal);
}

function finishDevDeployment(db: RunnerDatabase, proposal: ActionProposalRecord): void {
  if (!proposal.id.startsWith("handoff-dev-deploy:") || proposal.status !== "approved" || !devDeploymentPlanMatches(db, proposal)) return;
  const payload = proposal.actions[0]?.payload;
  if (payload?.dev_delivery_followup !== true || typeof payload.delivery_issue_id !== "number") return;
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
  const candidates = db.sqlite.query<{ id: number; title: string; description: string; project_id: string; updated_at: string; pending: number }, []>(`
    with actions as (
      select a.value from pi_action_proposals p,
        json_each(case when json_valid(p.actions_json) then p.actions_json else '[]' end) a
      where p.id like 'handoff-dev-deploy:%' and p.status = 'approved'
        and json_extract(a.value, '$.execution_status') = 'completed'
    ), deployed_issues as (
      select json_extract(value, '$.result.id') id from actions where json_extract(value, '$.type') = 'issue.create'
      union
      select json_extract(j.value, '$.issue_id') from actions a, json_each(a.value, '$.result.issues') j
      where json_extract(a.value, '$.type') = 'skill.run'
    )
    select i.id, i.title, i.description, i.project_id, i.updated_at,
      exists (select 1 from pi_action_proposals p,
        json_each(case when json_valid(p.actions_json) then p.actions_json else '[]' end) a
        where p.id like 'handoff-dev-deploy:%' and p.status = 'proposed'
          and json_extract(a.value, '$.payload.delivery_issue_id') = i.id) pending
    from issues i
    where i.status = 'done' and not exists (select 1 from deployed_issues d where d.id = i.id)
      and (select coalesce(max(e.id),0) from issue_events e where e.issue_id = i.id and e.type = 'handoff.prepared.v1'
        and json_array_length(json_extract(case when json_valid(e.payload) then e.payload else '{}' end, '$.handoff.changed_files')) > 0)
          > (select coalesce(max(d.id),0) from issue_events d where d.issue_id = i.id and d.type = '${DEPLOYED_EVENT}')
    order by i.updated_at desc, i.id desc
  `).all();
  const cutoff = Date.now() - 14 * 86_400_000;
  let skills: BusinessSkill[] | undefined;
  const eligibleProjects = new Map<string, boolean>();
  return candidates.filter((item) => {
    if (DEV_DEPLOYMENT_WORDS.test(item.title) || DEV_DEPLOYMENT_WORDS.test(item.description)) return false;
    if (item.pending) return true;
    if (!(Date.parse(item.updated_at) >= cutoff)) return false;
    if (!eligibleProjects.has(item.project_id)) {
      eligibleProjects.set(item.project_id, hasRecentDevDeployment(db, item.project_id)
        || (skills ??= authorizedBusinessSkills(db)).some(skill => isDevDeploymentSkill(skill, item.project_id)));
    }
    return eligibleProjects.get(item.project_id);
  })
    .slice(0, limit).map(({ id, title, project_id }) => ({ id, title, project_id }));
}
