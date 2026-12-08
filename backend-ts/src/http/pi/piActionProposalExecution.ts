import { devDeploymentPlanMatches, recordDevDeploymentSuccess } from "../../pi/issues/devDeploymentFollowup.ts";
import { createProposalPiAction, retryableProposal } from "./piActionProposalRetry.ts";
import { withIssueSourceText } from "../../pi/inbox/issueSourceText.ts";
import { withIssueAttachmentList } from "../../pi/inbox/attachments.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import {
  approveActionProposal,
  getActionProposal,
  getPiAction,
  updateActionProposalActions,
  type ActionProposalAction,
  type ActionProposalRecord,
  type PiAction
} from "../../db/repositories/pi.ts";
import { recordPiActionAuditEvent } from "../../pi/actions/actionEngine.ts";
import { isInboxProposal, type InboxAutonomyCategory } from "../../pi/actions/inboxAutonomy.ts";
import { recordInboxAutoRun } from "../../pi/actions/inboxAutonomyRecords.ts";
import { revertSkillRuleAfterFailure } from "./piAutonomyDecisions.ts";
import { decideSourcePermission, type SourcePermissionDecision } from "../../pi/actions/sourcePermissionPolicy.ts";
import { executeApprovedPiAction, resolvePiActionDecision, type PiActionDecisionContext } from "./piActionDecision.ts";
import { HttpError } from "../errors.ts";
import { cleanString, stringList, type JsonObject, firstString, objectValue } from "../../util/values.ts";
import { markSourceItems, firstExternalEvent, projectID, replyText, positiveID, parseJson } from "./piActionProposalValues.ts";

type ActionEditMap = Record<string, { payload?: JsonObject }>;
type ProposalExecutionContext = PiActionDecisionContext & { database: RunnerDatabase };

type ExecuteProposalInput = {
  actionEdits?: ActionEditMap;
  actor?: string;
  proposalID: string;
  /** 用户选择"批准，以后同类自动"（TD-3 第 6 节；只对 Inbox 提案有效） */
  approveAlways?: { scopeKind?: string; reason?: string };
  /** 由放权规则自动执行（TD-3 5.1 第 7 行）；内部调用，HTTP 不可传 */
  autonomy?: { ruleId: number; category: InboxAutonomyCategory };
  /** v0.4.0 M3：主 Pi 判定为事实类告知、已过 factNotice 的确定性检查后代发；内部调用，HTTP 不可传 */
  factNotice?: { matterId: number };
};

/** TD-3 5.3：Inbox 提案执行时忽略、并从执行 payload 中去掉的授权字段。 */
export const INBOX_IGNORED_AUTHORIZATION_FIELDS = [
  "source_policy", "reply_policy", "issue_policy", "auto_reply_enabled", "project_confirmed", "policy"
] as const;

export type ExecutionSummary = {
  error?: string;
  execution_status: string;
  pi_action_id: string;
  result?: JsonObject;
};

export async function approveAndExecuteActionProposal(
  context: ProposalExecutionContext,
  input: ExecuteProposalInput
): Promise<ActionProposalRecord & { executions: ExecutionSummary[] }> {
  const existing = requireProposal(context.database, input.proposalID);
  const edited = existing.status === "proposed" ? editedActions(existing, input.actionEdits) : existing.actions;
  if (!devDeploymentPlanMatches(context.database, { ...existing, actions: edited })) {
    throw new HttpError(409, "DEV deployment no longer matches the recorded plan");
  }
  const editable = existing.status === "proposed"
    ? updateActionProposalActions(context.database, existing.id, edited)
    : existing;
  const deferApproval = !!input.autonomy || !!input.factNotice || (editable.status === "proposed" && retryableProposal(editable));
  const approved = deferApproval || editable.status === "approved"
    ? editable
    : approveActionProposal(context.database, editable.id, cleanString(input.actor) || "user");
  const executions: ExecutionSummary[] = [];
  for (const action of approved.actions) executions.push(await executeProposalAction(context, approved, action, input));
  if (deferApproval && executions.every((item, index) => approved.actions[index]?.type === "skill.run"
    ? item.execution_status === "completed"
    : ["completed", "executing", "pending"].includes(item.execution_status))) {
    approveActionProposal(context.database, approved.id, cleanString(input.actor) || "user");
  }
  const updated = updateActionProposalActions(context.database, approved.id, withExecution(approved.actions, executions));
  markSourceItems(context.database, updated, executions);
  recordDevDeploymentSuccess(context.database, updated);
  return { ...updated, executions };
}

function requireProposal(db: RunnerDatabase, id: string): ActionProposalRecord {
  const proposal = getActionProposal(db, id);
  if (!proposal) throw new HttpError(404, "action proposal not found");
  if (proposal.status === "rejected") throw new HttpError(409, "action proposal already rejected");
  return proposal;
}

function editedActions(proposal: ActionProposalRecord, edits: ActionEditMap = {}): ActionProposalAction[] {
  return proposal.actions.map((action) => {
    const patch = edits[action.id]?.payload;
    if (!patch) return action;
    const changed = Object.entries(patch).some(([key, value]) => JSON.stringify(value) !== JSON.stringify(action.payload[key]));
    return { ...action, payload: { ...action.payload, ...patch,
      ...(action.payload.self_start ? { self_start: action.payload.self_start, self_start_edited: changed || action.payload.self_start_edited === true } : {})
    } };
  });
}

async function executeProposalAction(
  context: ProposalExecutionContext,
  proposal: ActionProposalRecord,
  action: ActionProposalAction,
  input: ExecuteProposalInput
): Promise<ExecutionSummary> {
  const actor = cleanString(input.actor) || "user";
  const inbox = isInboxProposal(proposal);
  const payload = inbox
    ? withoutAuthorizationFields(executablePayload(context.database, proposal, action))
    : executablePayload(context.database, proposal, action);
  // 5.3：Inbox 提案不走 sourcePermission（它从 payload 读授权）；是否需要确认只由放权判定决定，
  // 用户手动批准的路径一律先进待批再由用户的批准放行。
  const permission = inbox ? undefined : sourcePermission(proposal, action, payload);
  const confirmation = inbox ? input.autonomy === undefined && input.factNotice === undefined : requiresConfirmation(action, permission);
  const created = createProposalPiAction(context.database, {
    bus: context.bus,
    source: "action_proposal"
  }, {
    actionType: action.type,
    authorization: undefined,
    issueID: positiveID(payload.issue_id),
    payload,
    projectID: projectID(action, payload),
    rationale: action.rationale || proposal.summary,
    riskOverride: { requiresConfirmation: confirmation, riskLevel: action.risk }
  }, proposal, action, !!input.autonomy || !!input.factNotice, actor);
  const actionID = cleanString(created.action_id);
  recordSourcePolicyDecision(context.database, getPiAction(context.database, actionID), permission);
  if (input.autonomy) return summaryFromAction(await finishAutonomousAction(context, proposal, actionID, input.autonomy));
  if (input.factNotice) return summaryFromAction(await finishFactNoticeAction(context, proposal, actionID, input.factNotice));
  const final = await finishAction(context, actionID, actor, inbox ? input.approveAlways : undefined);
  return summaryFromAction(final);
}

async function finishAction(
  context: ProposalExecutionContext, id: string, actor: string, approveAlways?: ExecuteProposalInput["approveAlways"]
): Promise<PiAction> {
  const current = getPiAction(context.database, id);
  if (!current) throw new HttpError(500, "PI action missing after proposal execution enqueue");
  if (current.status === "pending") {
    return await resolvePiActionDecision(context, approveAlways
      ? { actionID: id, actor, decision: "approve_always", scopeKind: approveAlways.scopeKind, reason: approveAlways.reason }
      : { actionID: id, actor, decision: "approve" });
  }
  if (current.status === "approved") return await executeApprovedPiAction(context, id);
  return current;
}

/**
 * TD-3 5.2：规则放开时以 requiresConfirmation=false 交给 Action Gate，两者取更严格：Gate 仍判为需要确认
 * （待批）时留给用户，不代用户批准。执行完成后计入放行规则的 auto_runs 与每日上限。
 */
async function finishAutonomousAction(
  context: ProposalExecutionContext, proposal: ActionProposalRecord, id: string, autonomy: NonNullable<ExecuteProposalInput["autonomy"]>
): Promise<PiAction> {
  const current = getPiAction(context.database, id);
  if (!current) throw new HttpError(500, "PI action missing after proposal execution enqueue");
  recordPiActionAuditEvent(context.database, current, "inbox_autonomy_decision", {
    actor: "inbox_autonomy", decision: "auto", reason: "rule_auto", payload: { rule_id: autonomy.ruleId, proposal_id: proposal.id }
  });
  const final = current.status === "approved" ? await executeApprovedPiAction(context, id) : current;
  if (final.status === "completed" || final.status === "executing") {
    recordInboxAutoRun(context.database, { rule_id: autonomy.ruleId, pi_action_id: final.id, proposal_id: proposal.id, category: autonomy.category });
  }
  if (final.status === "failed") revertSkillRuleAfterFailure(context.database, autonomy.ruleId, final); // ADR-XW-0101：按技能自动办失败回到每次问
  return final;
}

/** 和放权自动执行一样两者取更严格：Gate 仍判为需要确认（待批）时留给主人，不代主人批准。 */
async function finishFactNoticeAction(
  context: ProposalExecutionContext, proposal: ActionProposalRecord, id: string, factNotice: NonNullable<ExecuteProposalInput["factNotice"]>
): Promise<PiAction> {
  const current = getPiAction(context.database, id);
  if (!current) throw new HttpError(500, "PI action missing after proposal execution enqueue");
  recordPiActionAuditEvent(context.database, current, "fact_notice_decision", {
    actor: "xuanwu_fact_notice", decision: "auto", reason: "fact_notice", payload: { matter_id: factNotice.matterId, proposal_id: proposal.id }
  });
  return current.status === "approved" ? await executeApprovedPiAction(context, id) : current;
}

function withoutAuthorizationFields(payload: JsonObject): JsonObject {
  const next = { ...payload };
  for (const field of INBOX_IGNORED_AUTHORIZATION_FIELDS) delete next[field];
  return next;
}

function executablePayload(
  db: RunnerDatabase,
  proposal: ActionProposalRecord,
  action: ActionProposalAction
): JsonObject {
  const payload = { ...action.payload };
  if (action.type === "issue.create") {
    const refs = [...action.evidence_refs, ...proposal.evidence_refs];
    return withIssueAttachmentList(db, withIssueSourceText(db, issueCreatePayload(proposal, action, payload), refs), refs);
  }
  if (action.type === "message.reply_draft" || action.type === "message.reply_send") {
    return replyPayload(db, proposal, action, payload);
  }
  if (action.type === "issue.status_lookup") return withProjectHint(action, payload);
  if (action.type === "memory.create") return withProposalTrace(proposal, action, {
    ...payload,
    approved_proposal_by: proposal.approved_by
  });
  return withProposalTrace(proposal, action, payload);
}

function withProposalTrace(
  proposal: ActionProposalRecord,
  action: ActionProposalAction,
  payload: JsonObject
): JsonObject {
  return {
    ...payload,
    evidence_refs: [...new Set([...stringList(payload.evidence_refs), ...action.evidence_refs, ...proposal.evidence_refs])],
    proposal_id: proposal.id,
    proposal_ref: `proposal:${proposal.id}`,
    source_item_ids: proposal.source_item_ids
  };
}

function issueCreatePayload(proposal: ActionProposalRecord, action: ActionProposalAction, payload: JsonObject): JsonObject {
  const sourceItem = proposal.source_item_ids[0] || "";
  const description = cleanString(payload.description) || cleanString(payload.body) || proposal.summary;
  return {
    ...payload,
    description,
    project_id: projectID(action, payload),
    source_excerpt: [`proposal:${proposal.id}`, ...proposal.evidence_refs].filter(Boolean).join("\n"),
    source_turn_id: sourceItem,
    status: cleanString(payload.status) || "triage"
  };
}

function replyPayload(
  db: RunnerDatabase,
  proposal: ActionProposalRecord,
  action: ActionProposalAction,
  payload: JsonObject
): JsonObject {
  const event = firstExternalEvent(db, [...stringList(payload.evidence_refs), ...action.evidence_refs, ...proposal.evidence_refs]);
  const normalized = objectValue(event?.normalized_message);
  const conversation = objectValue(normalized.conversation);
  const thread = objectValue(normalized.thread);
  const sender = objectValue(normalized.sender);
  return {
    ...payload,
    content: replyText(payload),
    external_event_id: positiveID(payload.external_event_id) || event?.id || 0,
    risk: action.risk,
    source: cleanString(payload.source) || event?.source || "action_proposal",
    actor: cleanString(payload.actor) || firstString(
      sender.id, normalized.actor_id, normalized.actorId, normalized.sender_id,
      normalized.senderId, normalized.user_id, normalized.userId, event?.actor
    ),
    target_person_id: cleanString(payload.target_person_id) || firstString(
      sender.id, normalized.person_id, normalized.personId, normalized.sender_id,
      normalized.senderId, normalized.user_id, normalized.userId, event?.actor
    ),
    target_chat_id: cleanString(payload.target_chat_id) || firstString(normalized.chat_id, normalized.chatId, conversation.id),
    target_message_id: cleanString(payload.target_message_id) || firstString(normalized.message_id, normalized.messageId, event?.external_id),
    target_thread_id: cleanString(payload.target_thread_id) || firstString(normalized.thread_id, normalized.threadId, thread.id)
  };
}

function withProjectHint(action: ActionProposalAction, payload: JsonObject): JsonObject {
  const project = projectID(action, payload);
  return project === "" ? payload : { ...payload, project_id: project };
}

function sourcePermission(
  proposal: ActionProposalRecord,
  action: ActionProposalAction,
  payload: JsonObject
): SourcePermissionDecision | undefined {
  if (!sourcePolicyAction(action.type)) return undefined;
  return decideSourcePermission({
    actionRisk: action.risk,
    actionType: action.type,
    actor: cleanString(payload.actor),
    automation: cleanString(payload.automation_id ?? payload.automation),
    chat: cleanString(payload.target_chat_id),
    issuePolicy: objectValue(payload.issue_policy),
    person: cleanString(payload.target_person_id),
    payload,
    projectConfirmed: payload.project_confirmed === true,
    replyPolicy: replyPolicyInput(payload),
    skill: cleanString(payload.skill_id) || proposal.skill_run_id,
    source: cleanString(payload.source),
    sourcePolicy: objectValue(payload.source_policy),
    tool: cleanString(payload.tool) || action.type
  });
}

function sourcePolicyAction(type: string): boolean {
  return type === "message.reply_send" || type === "issue.create" ||
    type === "issue.enqueue" || type === "issue.schedule_enqueue";
}

function replyPolicyInput(payload: JsonObject): JsonObject {
  const direct = objectValue(payload.reply_policy ?? payload.policy);
  if (payload.auto_reply_enabled !== true) return direct;
  return { ...direct, auto_reply_enabled: true };
}

function requiresConfirmation(
  action: ActionProposalAction,
  decision: SourcePermissionDecision | undefined
): boolean {
  if (decision?.canAutoExecute === true && issuePolicyAction(action.type)) return false;
  return action.requires_approval || decision?.requiresApproval === true;
}

function issuePolicyAction(type: string): boolean {
  return type === "issue.create" || type === "issue.enqueue" || type === "issue.schedule_enqueue";
}

function recordSourcePolicyDecision(
  db: RunnerDatabase,
  action: PiAction | null,
  decision: SourcePermissionDecision | undefined
): void {
  if (!action || !decision) return;
  recordPiActionAuditEvent(db, action, "source_policy_decision", {
    actor: "source_policy",
    decision: decision.canAutoExecute ? "execute" : "ask",
    payload: decision.audit,
    reason: decision.reason
  });
}

function summaryFromAction(action: PiAction): ExecutionSummary {
  const result = objectValue(parseJson(action.result_json));
  return {
    error: cleanString(result.error) || undefined,
    execution_status: action.status,
    pi_action_id: action.id,
    result: Object.keys(result).length > 0 ? result : undefined
  };
}

function withExecution(actions: ActionProposalAction[], executions: ExecutionSummary[]): ActionProposalAction[] {
  return actions.map((action, index) => ({ ...action, ...executions[index] }));
}
