import { getPiAction, updatePiAction, type PiAction } from "../../db/repositories/pi.ts";
import { publishPiActionEvent, recordPiActionAuditEvent } from "../../pi/actions/actionEngine.ts";
import { HttpError } from "../errors.ts";
import { grantPiMcpCapabilityApproval } from "../../db/repositories/pi.ts";
import { readMcpCapability, readMcpServer } from "../../mcp/registry.ts";
import { mcpCapabilityFingerprint } from "../../mcp/approvalPolicy.ts";
import { getPiMcpCapability } from "../../db/repositories/piMcpCapabilities.ts";
import { cleanString } from "../../util/values.ts";
import { alwaysAllowableProgram } from "../../pi/tools/hostShell.ts";
import { grantHostShellProgram } from "../../pi/tools/hostShellAllow.ts";
import type { PiActionDecisionContext, PiActionResolveInput } from "./piActionDecision.model.ts";
import { applyInboxApproval, applyInboxRejection, grantInboxApproveAlways, inboxActionLink, type InboxActionLink } from "./piAutonomyDecisions.ts";
import { approveAction, actor, requireCurrentApprovableAction, isTerminal, assertApprovableGate, requireAction, writeAction, statusResult } from "./piActionDecision.assertFreshPiAction.ts";
import { parsePayload } from "../../util/json.ts";

export async function resolvePiActionDecision(
  context: PiActionDecisionContext,
  input: PiActionResolveInput
): Promise<PiAction> {
  if (input.decision === "approve" || input.decision === "approve_always" || input.decision === "reject") {
    const link = inboxActionLink(context.database, getPiAction(context.database, input.actionID));
    if (link) return await resolveInboxActionDecision(context, input, link);
  }
  if (input.decision === "approve") return approveAction(context, input.actionID, actor(input.actor));
  if (input.decision === "approve_always") {
    if (getPiAction(context.database, input.actionID)?.action_type === "host.shell_exec") {
      return approveAlwaysHostShellAction(context, input.actionID, actor(input.actor));
    }
    return approveAlwaysMcpAction(context, input.actionID, actor(input.actor), input.reason, input.scopeKind);
  }
  if (input.decision === "reject") return rejectAction(context, input.actionID, actor(input.actor), input.reason);
  if (input.decision === "request_changes") {
    return requestChangesAction(context, input.actionID, actor(input.actor), input.comment || input.reason);
  }
  return snoozeAction(context, input.actionID, actor(input.actor), input.snoozedUntil ?? "", input.reason);
}

/**
 * TD-3：Inbox 提案生成的动作。approve / reject 照常处理并计数（第 7 节）；`approve_always` 走放权规则
 * （第 6 节，按 `scope_kind` 写 auto），不走 MCP 的能力授权。只有真正从待批状态被决定时才计数。
 */
async function resolveInboxActionDecision(
  context: PiActionDecisionContext, input: PiActionResolveInput, link: InboxActionLink
): Promise<PiAction> {
  const actorID = actor(input.actor);
  const before = requireAction(context.database, input.actionID);
  const decidable = !isTerminal(before) && before.status !== "executing" && before.status !== "approved";
  if (input.decision === "reject") {
    const rejected = rejectAction(context, input.actionID, actorID, input.reason);
    if (decidable && rejected.status === "rejected" && link.category) {
      applyInboxRejection(context.database, link.category, actorID, input.reason);
    }
    return rejected;
  }
  if (input.decision === "approve_always" && decidable) {
    grantInboxApproveAlways(context.database, link, actorID, input.scopeKind, input.reason);
  }
  const approved = await approveAction(context, input.actionID, actorID);
  if (decidable && (approved.status === "completed" || approved.status === "executing")) applyInboxApproval(context.database, link);
  return approved;
}

/** host_shell：批准这一次，并把这个程序加进"以后都允许"名单。只有单条简单命令、且不在禁止名单的程序才行。 */
async function approveAlwaysHostShellAction(context: PiActionDecisionContext, id: string, actorID: string): Promise<PiAction> {
  const action = requireCurrentApprovableAction(context.database, id);
  if (isTerminal(action) || action.status === "executing") return action;
  assertApprovableGate(action);
  const command = cleanString(parsePayload(action.payload_json).command);
  const program = alwaysAllowableProgram(command);
  if (!program) throw new HttpError(400, "这条命令不能设为以后都允许（不是单条简单命令，或程序不允许长期放行）");
  grantHostShellProgram(context.database, { program, grantedBy: actorID, example: command });
  recordPiActionAuditEvent(context.database, action, "host_shell_always_allow_granted", { actor: actorID, decision: "approve_always", payload: { program } });
  return await approveAction(context, id, actorID);
}

export async function approveAlwaysMcpAction(
  context: PiActionDecisionContext,
  id: string,
  actorID: string,
  reason?: string,
  scopeKind?: string
): Promise<PiAction> {
  const action = requireCurrentApprovableAction(context.database, id);
  if (isTerminal(action) || action.status === "executing") return action;
  if (action.action_type !== "mcp.tool.call") throw new HttpError(400, "approve_always only supports MCP tool calls");
  assertApprovableGate(action);
  // 默认实例级：授权跟着用户本人走，App 对话和各项目都生效。只有显式 scope_kind=project 才限定到当前项目。
  const grantProjectID = cleanString(scopeKind) === "project" ? action.project_id : "";
  const payload = parsePayload(action.payload_json);
  const capabilityID = cleanString(payload.capability_id);
  if (!getPiMcpCapability(context.database, capabilityID)) {
    throw new HttpError(409, "Persistent approval requires an installed MCP capability");
  }
  const capability = readMcpCapability(capabilityID, { database: context.database });
  const server = capability ? readMcpServer(capability.server_id, { database: context.database }) : null;
  if (!capability || !server) throw new HttpError(409, "MCP capability is no longer available");
  const fingerprint = mcpCapabilityFingerprint(server, capability);
  const proposedFingerprint = cleanString(payload.capability_fingerprint);
  if (proposedFingerprint !== "" && proposedFingerprint !== fingerprint) {
    throw new HttpError(409, "MCP capability changed after approval was requested");
  }
  const grant = grantPiMcpCapabilityApproval(context.database, {
    capabilityFingerprint: fingerprint,
    capabilityID,
    grantedBy: actorID,
    projectID: grantProjectID,
    reason: cleanString(reason) || (grantProjectID ? "user always allowed MCP capability for project" : "user always allowed MCP capability")
  });
  recordPiActionAuditEvent(context.database, action, "mcp_approval_grant_created", {
    actor: actorID,
    decision: "approve_always",
    payload: { capability_id: capabilityID, grant_id: grant.id, project_id: grantProjectID, scope: grantProjectID ? "project" : "instance" }
  });
  return await approveAction(context, id, actorID);
}

export function rejectAction(context: PiActionDecisionContext, id: string, actorID: string, reason?: string): PiAction {
  const action = requireAction(context.database, id);
  if (action.status === "rejected" || isExecuted(action)) return action;
  const rejected = writeAction(context, action, "rejected", statusResult(action, "rejected"), "pi.action_rejected", {
    decided_by: actorID
  });
  recordPiActionAuditEvent(context.database, rejected, "approval_decision", {
    actor: rejected.decided_by, decision: "reject", reason: cleanString(reason) || "user rejected action"
  });
  return rejected;
}

export function requestChangesAction(
  context: PiActionDecisionContext,
  id: string,
  actorID: string,
  comment?: string
): PiAction {
  const action = requireAction(context.database, id);
  if (isExecuted(action)) return action;
  const requested = cleanString(comment);
  const next = updatePiAction(context.database, action.id, {
    decided_by: actorID,
    requested_changes: requested,
    result_json: JSON.stringify({ ...statusResult(action, "changes_requested"), requested_changes: requested }),
    status: "changes_requested"
  });
  recordPiActionAuditEvent(context.database, next, "approval_decision", {
    actor: next.decided_by, decision: "request_changes", reason: requested
  });
  publishPiActionEvent(context.bus, "pi.action_changes_requested", next);
  return next;
}

export function snoozeAction(
  context: PiActionDecisionContext,
  id: string,
  actorID: string,
  until: string,
  reason?: string
): PiAction {
  const action = requireAction(context.database, id);
  if (isExecuted(action)) return action;
  const snoozedUntil = cleanString(until);
  assertSnoozedUntil(snoozedUntil);
  const snoozeReason = cleanString(reason) || "user snoozed action";
  const next = updatePiAction(context.database, action.id, {
    decided_by: actorID,
    gate_decision: "snooze",
    result_json: JSON.stringify({ ...statusResult(action, "snoozed"), snoozed_until: snoozedUntil }),
    snoozed_until: snoozedUntil,
    status: "snoozed"
  });
  recordPiActionAuditEvent(context.database, next, "approval_decision", {
    actor: next.decided_by, decision: "snooze", reason: snoozeReason
  });
  publishPiActionEvent(context.bus, "pi.action_snoozed", next);
  return next;
}

export function assertSnoozedUntil(until: string): void {
  if (until === "") throw new HttpError(400, "snoozed_until 不能为空");
  if (!Number.isFinite(Date.parse(until))) throw new HttpError(400, "snoozed_until 必须是合法时间");
}

export function isExecuted(action: PiAction): boolean {
  return action.status === "completed" || action.status === "failed" || action.status === "executing";
}
