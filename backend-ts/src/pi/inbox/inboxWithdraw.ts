/**
 * 对方不再需要之前那件事时撤掉它。要不要撤，由分拣模型读完上下文判断（结论上的 withdraw，指认 o / m 编号），
 * 这里不做任何关键词判断，只按模型指认的那件事执行，并且只做可以安全撤回的部分：
 * - 还没处理的卡（提案 / 待办）：收起；
 * - 还没开跑的任务：取消；
 * - 已经在跑的任务：不停，告诉用户，由用户决定。
 * 分拣代码不直接联系用户：通知文字交给 runner 的 onWithdrawNotices，由运行时发出（同 onStandingAsks）。
 *
 * 2026-12-14 孟浩：「排查对齐问题」(#1286) 之后说「没事 其实也还可以 先这样吧…麻烦后续推下正式」，
 * 分拣建了推正式的任务，却没法表达「排查那件不用了」，#1286 只能用户手动取消。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { cancelIssue } from "../../db/repositories/issueActions.ts";
import { recordIssueEvent } from "../../db/repositories/issueEvents.ts";
import { getInboxDecision } from "../../db/repositories/inbox/inboxDecisions.ts";
import { updateAttentionInboxItemStatus } from "../../db/repositories/intakeRuns.ts";
import { getActionProposal, rejectActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { bt } from "../../i18n/text.ts";
import { resolveMatterId, setMatterStatus } from "../matters/matterStore.ts";
import { attentionStatus, proposalIssue } from "./triageContextParts.ts";

export type WithdrawTarget = { ref: string; reason: string; decision_id?: number; matter_id?: number };
export const WITHDRAW_ACTOR = "inbox_triage_withdraw";
export const WITHDRAW_REASON = "inbox_withdrawn";

type IssueRow = { id: number; status: string; attempt_count: number };
export type WithdrawOutcome = { cancelled: number[]; running: number[]; cards: number };

export type WithdrawNotice = { key: string; text: string; issue_id: number };

export function applyWithdrawals(db: RunnerDatabase, input: {
  chatId: number; targets: WithdrawTarget[]; who: string; eventIds: number[]; triageRunId: number; now: Date;
}): WithdrawNotice[] {
  const notices: WithdrawNotice[] = [];
  for (const target of input.targets) {
    const outcome: WithdrawOutcome = { cancelled: [], running: [], cards: 0 };
    if (target.decision_id) withdrawDecision(db, target.decision_id, input.chatId, outcome, input.now);
    if (target.matter_id) withdrawMatter(db, target.matter_id, outcome, input.now);
    for (const id of outcome.cancelled) {
      recordIssueEvent(db, id, "issue.inbox_withdrawn.v1", { reason: target.reason, event_ids: input.eventIds, triage_run_id: input.triageRunId });
    }
    createPiActionEvent(db, {
      action_id: `inbox_chat:${input.chatId}:withdraw:${input.triageRunId}:${target.ref}`, actor: WITHDRAW_ACTOR,
      event_type: "inbox.withdrawn", decision: "withdraw", reason: target.reason,
      payload_json: JSON.stringify({ ...target, inbox_chat_id: input.chatId, triage_run_id: input.triageRunId, event_ids: input.eventIds, ...outcome })
    });
    const text = withdrawNoticeText(input.who, target.reason, outcome);
    if (text) notices.push({ key: `inbox-withdraw:${input.triageRunId}:${target.ref}`, text, issue_id: outcome.cancelled[0] ?? outcome.running[0] ?? 0 });
  }
  return notices;
}

function withdrawDecision(db: RunnerDatabase, decisionId: number, chatId: number, outcome: WithdrawOutcome, now: Date): void {
  const decision = getInboxDecision(db, decisionId);
  if (!decision || decision.inbox_chat_id !== chatId) return;
  if (decision.proposal_id) {
    const proposal = getActionProposal(db, decision.proposal_id);
    if (proposal?.status === "proposed") {
      rejectActionProposal(db, proposal.id, WITHDRAW_ACTOR, WITHDRAW_REASON);
      outcome.cards++;
    }
    const issue = proposalIssue(db, decision.proposal_id);
    if (issue) withdrawIssue(db, issue, outcome);
  }
  if (decision.attention_item_id > 0 && attentionStatus(db, decision.attention_item_id) === "new") {
    updateAttentionInboxItemStatus(db, decision.attention_item_id, "ignored", now);
    outcome.cards++;
  }
}

function withdrawMatter(db: RunnerDatabase, matterId: number, outcome: WithdrawOutcome, now: Date): void {
  const id = resolveMatterId(db, matterId);
  const issues = db.sqlite.query<IssueRow, [number]>(`
    select i.id, i.status, i.attempt_count from matter_links l join issues i on cast(i.id as text) = l.entity_id
    where l.matter_id = ? and l.entity_type = 'issue' and i.status in ('triage', 'todo', 'in_progress')
  `).all(id);
  for (const issue of issues) withdrawIssue(db, issue, outcome);
  const proposals = db.sqlite.query<{ id: string }, [number]>(`
    select p.id from matter_links l join pi_action_proposals p on p.id = l.entity_id
    where l.matter_id = ? and l.entity_type = 'pi_action_proposal' and p.status = 'proposed'
  `).all(id);
  for (const proposal of proposals) {
    rejectActionProposal(db, proposal.id, WITHDRAW_ACTOR, WITHDRAW_REASON);
    outcome.cards++;
  }
  if (outcome.running.length === 0) setMatterStatus(db, id, "dropped", now);
}

function withdrawIssue(db: RunnerDatabase, issue: IssueRow, outcome: WithdrawOutcome): void {
  if (!["triage", "todo", "in_progress"].includes(issue.status)) return;
  if (issue.status === "in_progress" || issue.attempt_count > 0) {
    if (!outcome.running.includes(issue.id)) outcome.running.push(issue.id);
    return;
  }
  cancelIssue(db, issue.id, WITHDRAW_REASON);
  if (!outcome.cancelled.includes(issue.id)) outcome.cancelled.push(issue.id);
}

/** 告诉用户撤了什么、没撤什么。 */
export function withdrawNoticeText(who: string, reason: string, outcome: WithdrawOutcome): string {
  const ids = (list: number[]) => list.map((id) => `#${id}`).join("、");
  const parts = [
    ...(outcome.cancelled.length ? [bt("b.pi.inbox.withdraw.cancelled", { ids: ids(outcome.cancelled) })] : []),
    ...(outcome.running.length ? [bt("b.pi.inbox.withdraw.running", { ids: ids(outcome.running) })] : []),
    ...(!outcome.cancelled.length && !outcome.running.length && outcome.cards ? [bt("b.pi.inbox.withdraw.card")] : [])
  ];
  if (!parts.length) return "";
  return `${bt("b.pi.inbox.withdraw.lead", { who: who || bt("b.pi.inbox.withdraw.someone"), reason })}${parts.join("")}`;
}
