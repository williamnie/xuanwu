import { parsePayload } from "../../util/json.ts";
import { cleanString } from "../../util/values.ts";
import { evaluatePiActionFreshness } from "../../pi/actions/actionFreshness.ts";
import { mcpCapabilityFingerprint } from "../../mcp/approvalPolicy.ts";
import { readMcpCapability, readMcpServer } from "../../mcp/registry.ts";
import { dispatchPiAction, type ProjectLoopStarter } from "./piActionDispatch.ts";
import { HttpError } from "../errors.ts";
import { publishPiActionEvent, recordPiActionAuditEvent } from "../../pi/actions/actionEngine.ts";
import { getPiAction, updatePiAction, type PiAction, type PiActionInput, grantPiMcpCapabilityApproval } from "../../db/repositories/pi.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import type { SystemRestartAuditEvent } from "../system/systemRestartApi.ts";
import type { RunnerConfig } from "../../config/env.ts";
import type { ExecutorProvider, ExecutorProviderId } from "../../providers/types.ts";
import type { EventBus } from "../../events/bus.ts";
import { applyInboxApproval, applyInboxRejection, grantInboxApproveAlways, inboxActionLink, type InboxActionLink } from "./piAutonomyDecisions.ts";
import { grantHostShellProgram } from "../../pi/tools/hostShellAllow.ts";
import { alwaysAllowableProgram } from "../../pi/tools/hostShell.ts";
import { getPiMcpCapability } from "../../db/repositories/piMcpCapabilities.ts";
import { bt } from "../../i18n/text.ts";

export async function approveAction(context: PiActionDecisionContext, id: string, actorID: string): Promise<PiAction> {
  const action = requireCurrentApprovableAction(context.database, id);
  if (isTerminal(action) || action.status === "executing") return action;
  assertApprovableGate(action);
  assertCurrentMcpCapability(context.database, action);
  assertFreshPiAction(context, action, "approval");
  const approved = action.status === "approved" ? action : approvePendingAction(context, action, actorID);
  return await executeApprovedPiAction(context, approved.id);
}

export async function executeApprovedPiAction(context: PiActionDecisionContext, id: string): Promise<PiAction> {
  const action = requireAction(context.database, id);
  if (isFinished(action)) return action;
  if (action.status === "executing") return action;
  if (action.status !== "approved") {
    throw new HttpError(400, "PI action must be approved before execute");
  }
  assertExecutableGate(action);
  assertFreshPiAction(context, action, "dispatch");
  const executing = writeExecutingAction(context, action);
  try {
    return completeAction(context, executing, await dispatchPiAction(context, executing));
  } catch (error) {
    const failed = writeAction(context, executing, "failed", { error: safeError(error) }, "pi.action_failed");
    recordPiActionAuditEvent(context.database, failed, "execution_error", { actor: "executor", error: safeError(error) });
    return failed;
  }
}

export function assertFreshPiAction(
  context: PiActionDecisionContext,
  action: PiAction,
  phase: "approval" | "dispatch"
): void {
  const freshness = approvalLeaseExpired(action)
    ? { fresh: false as const, reason: "approval_expired" }
    : evaluatePiActionFreshness(context.database, action);
  if (freshness.fresh) return;
  const reason = `${phase}:${freshness.reason}`;
  const rejected = writeAction(
    context,
    action,
    "rejected",
    { action_id: action.id, reason, status: "rejected" },
    "pi.action_rejected",
    { decided_by: "system:action_revalidation" }
  );
  recordPiActionAuditEvent(context.database, rejected, "approval_stale", {
    actor: rejected.decided_by,
    decision: "reject",
    reason,
    payload: freshness.supersededBy ? { superseded_by: freshness.supersededBy } : {}
  });
  throw new HttpError(409, `PI action is stale: ${freshness.reason}`);
}

export function approvalLeaseExpired(action: PiAction): boolean {
  if (action.lease_expires_at === "") return false;
  const expiresAt = Date.parse(action.lease_expires_at);
  return Number.isFinite(expiresAt) && expiresAt <= Date.now();
}

export function completeAction(context: PiActionDecisionContext, action: PiAction, result: unknown): PiAction {
  const completed = writeAction(context, action, "completed", result ?? null, "pi.action_completed");
  recordPiActionAuditEvent(context.database, completed, "execution_result", { actor: "executor", result });
  return completed;
}

export function approvePendingAction(context: PiActionDecisionContext, action: PiAction, actorID: string): PiAction {
  const approved = writeAction(context, action, "approved", approvedResult(action), "pi.action_approved", {
    approved_by: actorID
  });
  recordPiActionAuditEvent(context.database, approved, "approval_decision", {
    actor: approved.approved_by || actorID, decision: "approve", reason: "user approved action"
  });
  return approved;
}

export function writeExecutingAction(context: PiActionDecisionContext, action: PiAction): PiAction {
  const executing = writeAction(context, action, "executing", statusResult(action, "executing"), "pi.action_executing");
  recordPiActionAuditEvent(context.database, executing, "execution_started", { actor: "gate", decision: "execute" });
  return executing;
}

export function writeAction(
  context: PiActionDecisionContext,
  action: PiAction,
  status: string,
  result: unknown,
  eventType?: string,
  patch: PiActionInput = {}
): PiAction {
  const next = updatePiAction(context.database, action.id, { ...patch, status, result_json: JSON.stringify(result) });
  if (eventType) publishPiActionEvent(context.bus, eventType, next);
  return next;
}

export function approvedResult(action: PiAction): Record<string, unknown> {
  return { ...statusResult(action, "approved"), approved_at: new Date().toISOString() };
}

export function statusResult(action: PiAction, status: string): Record<string, unknown> {
  return { action_id: action.id, action_type: action.action_type, status };
}

export function requireAction(db: RunnerDatabase, id: string): PiAction {
  const action = getPiAction(db, id);
  if (!action) throw new HttpError(404, bt("b.http.pi.piActionDecision.1"));
  return action;
}

export function requireCurrentApprovableAction(db: RunnerDatabase, id: string): PiAction {
  const action = requireAction(db, id);
  if (action.lease_expires_at === "") return action;
  const expiresAt = Date.parse(action.lease_expires_at);
  if (!Number.isFinite(expiresAt) || expiresAt > Date.now()) return action;
  if (action.status === "pending") {
    const expired = updatePiAction(db, action.id, {
      decided_by: "system:approval_ttl",
      result_json: JSON.stringify({ action_id: action.id, reason: "approval_ttl_expired", status: "rejected" }),
      status: "rejected"
    });
    recordPiActionAuditEvent(db, expired, "approval_expired", {
      actor: "system:approval_ttl",
      decision: "reject",
      reason: "PI action approval window expired"
    });
  }
  throw new HttpError(409, "PI action approval request expired");
}

export function assertCurrentMcpCapability(db: RunnerDatabase, action: PiAction): void {
  if (action.action_type !== "mcp.tool.call") return;
  const payload = parsePayload(action.payload_json);
  const proposedFingerprint = cleanString(payload.capability_fingerprint);
  if (proposedFingerprint === "") return;
  const capability = readMcpCapability(cleanString(payload.capability_id), { database: db });
  const server = capability ? readMcpServer(capability.server_id, { database: db }) : null;
  if (!capability || !server) throw new HttpError(409, "MCP capability is no longer enabled");
  if (mcpCapabilityFingerprint(server, capability) !== proposedFingerprint) {
    throw new HttpError(409, "MCP capability changed after approval was requested");
  }
}

export function assertApprovableGate(action: PiAction): void {
  if (action.status === "denied" || action.gate_decision === "deny") {
    throw new HttpError(409, "PI action was denied by approval gate");
  }
  if (action.status !== "pending" && action.status !== "approved") {
    throw new HttpError(409, `PI action cannot be approved from status ${action.status}`);
  }
  if (action.gate_decision !== "ask" && action.gate_decision !== "execute") {
    throw new HttpError(409, "PI action must pass approval gate before approve");
  }
}

export function assertExecutableGate(action: PiAction): void {
  if (action.gate_decision === "deny") throw new HttpError(409, "PI action was denied by approval gate");
  if (action.gate_decision === "snooze") throw new HttpError(409, "PI action is snoozed by approval gate");
  if (action.gate_decision !== "ask" && action.gate_decision !== "execute") {
    throw new HttpError(409, "PI action must pass approval gate before execute");
  }
}

export function isFinished(action: PiAction): boolean {
  return action.status === "completed" || action.status === "failed";
}

export function isTerminal(action: PiAction): boolean {
  return isFinished(action) || action.status === "rejected";
}

export function actor(value: unknown): string {
  return cleanString(value) || "user";
}

export function safeError(error: unknown): string {
  return error instanceof Error ? error.message : "PI action failed";
}

export type PiActionDecisionContext = {
  auditSystemRestart?: (event: SystemRestartAuditEvent) => void;
  bus?: EventBus;
  config?: RunnerConfig;
  database: RunnerDatabase;
  providers?: Partial<Record<ExecutorProviderId, ExecutorProvider>>;
  restartDelayMs?: number;
  restartProcess?: () => void;
  startProjectLoop?: ProjectLoopStarter;
  supervisorManaged?: boolean;
};

export type PiActionResolveDecision = "approve" | "approve_always" | "reject" | "request_changes" | "snooze";

export type PiActionResolveInput = {
  actionID: string;
  actor?: string;
  comment?: string;
  decision: PiActionResolveDecision;
  reason?: string;
  /** TD-3：Inbox 动作 `approve_always` 的放开范围（chat | person | source，默认 chat） */
  scopeKind?: string;
  snoozedUntil?: string;
};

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
  const payload = parsePayload(action.payload_json);
  const command = cleanString(payload.command);
  const program = alwaysAllowableProgram(command);
  // 卡片上没给这个选项的（后台回合里点了也没用的），直接调接口也不行。
  if (!program || cleanString(payload.always_allow_program) !== program) throw new HttpError(400, bt("b.http.pi.piActionDecision.2"));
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
  if (until === "") throw new HttpError(400, bt("b.http.pi.piActionDecision.3"));
  if (!Number.isFinite(Date.parse(until))) throw new HttpError(400, bt("b.http.pi.piActionDecision.4"));
}

export function isExecuted(action: PiAction): boolean {
  return action.status === "completed" || action.status === "failed" || action.status === "executing";
}
