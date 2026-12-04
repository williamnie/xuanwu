/**
 * TD-3 第 5 节：Inbox 提案落地后由系统调用，按放权规则决定问 / 自动 / 禁止。
 *
 * - ask：提案保持 `proposed`，等用户在界面上批准（现有路径）。
 * - auto：以 `inbox_autonomy` 身份批准提案并执行；执行时 requiresConfirmation=false 交给 Action Gate，
 *   Gate 仍要求确认时动作留在待批，不代用户批准（5.2 两者取更严格）。
 * - deny：提案以 `inbox_autonomy` 身份驳回，原因 `rule_deny`；不计入用户驳回。
 *
 * 不读 payload 的任何授权字段（5.3）；判定上下文见 `evaluateInboxAutonomy`。
 */
import { getActionProposal, rejectActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { evaluateInboxAutonomy, isInboxProposal, type InboxAutonomyDecision } from "../../pi/actions/inboxAutonomy.ts";
import { approveAndExecuteActionProposal } from "./piActionProposalExecution.ts";
import type { PiActionDecisionContext } from "./piActionDecision.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { ownWorkOn, proposalMatter } from "../../pi/backstop/openMatters.ts";
import type { TriageModel } from "../../pi/inbox/triageRunner.ts";
import { skillMayRunUnasked } from "../../skills/business/skillAutoCheck.ts";
import { recordAutonomyLedger } from "../../pi/brain/brainLedgerHooks.ts";

export const INBOX_AUTONOMY_ACTOR = "inbox_autonomy";

export type InboxProposalAutonomyResult = {
  proposal_id: string;
  status: "skipped" | "asked" | "auto_executed" | "auto_pending_gate" | "denied";
  decision?: InboxAutonomyDecision;
  pi_action_id?: string;
};

export type InboxProposalAutonomyOptions = { offDuty?: boolean; now?: Date; skillCheckModel?: TriageModel };

export async function runInboxProposalAutonomy(
  context: PiActionDecisionContext & { database: RunnerDatabase }, proposalId: string, options: InboxProposalAutonomyOptions = {}
): Promise<InboxProposalAutonomyResult> {
  const proposal = getActionProposal(context.database, proposalId);
  if (!proposal || !isInboxProposal(proposal) || proposal.status !== "proposed" || proposal.actions.length !== 1) {
    return { proposal_id: proposalId, status: "skipped" };
  }
  const action = proposal.actions[0];
  const { decision, category } = evaluateInboxAutonomy(context.database, proposal, action, { now: options.now, offDuty: options.offDuty });
  if (decision.result === "deny") {
    rejectActionProposal(context.database, proposal.id, INBOX_AUTONOMY_ACTOR, "rule_deny");
    return { proposal_id: proposal.id, status: "denied", decision };
  }
  if (decision.result !== "auto" || !category) return { proposal_id: proposal.id, status: "asked", decision };
  // ADR-XW-0103 §6.1：用户自己已经在做的，不自动跑技能，留着卡让用户定，避免两个 agent 做同一件事。
  if (action.type === "skill.run" && ownWorkOn(context.database, proposalMatter(context.database, proposal), options.now ?? new Date())) return { proposal_id: proposal.id, status: "asked", decision };
  if (action.type === "skill.run") {
    if (!await skillMayRunUnasked(context.database, proposal, { model: options.skillCheckModel, now: options.now })) return { proposal_id: proposal.id, status: "asked", decision };
    // 核对要几秒，用户可能已经点了这张卡，或改了放权、自己动手了。
    const current = getActionProposal(context.database, proposal.id);
    if (current?.status !== "proposed" || evaluateInboxAutonomy(context.database, current, action, { now: options.now, offDuty: options.offDuty }).decision.result !== "auto"
      || ownWorkOn(context.database, proposalMatter(context.database, current), options.now ?? new Date())) return { proposal_id: proposal.id, status: "asked", decision };
  }
  const result = await approveAndExecuteActionProposal(context, {
    actor: INBOX_AUTONOMY_ACTOR, proposalID: proposal.id, autonomy: { ruleId: decision.rule_id, category }
  });
  const execution = result.executions[0];
  return {
    proposal_id: proposal.id,
    status: execution?.execution_status === "pending" ? "auto_pending_gate"
      : ["completed", "executing"].includes(execution?.execution_status ?? "") ? "auto_executed" : "asked",
    decision,
    pi_action_id: execution?.pi_action_id
  };
}

/** 分拣落地后批量调用（`TriageRunnerOptions.onProposalsCreated`）。单个提案失败不影响其他提案。 */
export async function runInboxProposalsAutonomy(
  context: PiActionDecisionContext & { database: RunnerDatabase }, proposalIds: string[], options: InboxProposalAutonomyOptions = {}
): Promise<InboxProposalAutonomyResult[]> {
  const results: InboxProposalAutonomyResult[] = [];
  for (const id of proposalIds) {
    try {
      results.push(await runInboxProposalAutonomy(context, id, options));
    } catch {
      results.push({ proposal_id: id, status: "asked" });
    }
    recordAutonomyLedger(context.database, results.at(-1)!);
  }
  return results;
}
