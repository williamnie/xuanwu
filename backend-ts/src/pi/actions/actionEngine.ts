import type { RunnerDatabase } from "../../db/database.ts";
import {
  createPiAction,
  getPiAction,
  getPiActionByIdempotencyKey,
  updatePiAction,
  type PiAction
} from "../../db/repositories/pi.ts";
import type { EventBus } from "../../events/bus.ts";

export { classifyPiActionRisk, decidePiAuthorization, gatePiActionEnvelope } from "./actionGate.ts";
export { acquireGuardianActionLease, actionLeaseTtlMs } from "../guardian/guardianActionLease.ts";
export { publishPiActionEvent, recordPiActionAuditEvent } from "./actionAudit.ts";
import {
  gatePiActionEnvelope,
  type PiActionDecision,
  type PiActionEnvelope,
  type PiGateDecision,
  type PiGatePolicy
} from "./actionGate.ts";
import { normalizePiActionEnvelope } from "./actionEnvelope.ts";
import { publishGateEvent, publishPiActionEvent, recordPiActionAuditEvent } from "./actionAudit.ts";
import { actionRecordMetadata } from "./actionRecordMetadata.ts";
import { piActionApprovalExpiresAt } from "../mcp/mcpApprovalExpiry.ts";
import { actionResult, actionResultFromRecord } from "./actionResults.ts";
import { replayDeniedAction } from "./actionDenials.ts";
import { cleanString } from "../../util/values.ts";

export type PiActionRequest = {
  actionType: string;
  authorization?: PiGatePolicy;
  conversationID?: string;
  goalID?: string;
  goal_id?: string;
  guardianDecisionID?: string;
  idempotencyKey?: string;
  issueID?: number;
  payload: Record<string, unknown>;
  projectID?: string;
  rationale?: string;
  preconditionFailure?: string;
  riskOverride?: { requiresConfirmation?: boolean; riskLevel?: PiActionEnvelope["risk_level"] };
};

export type PiActionContext = {
  authorization?: PiGatePolicy;
  bus?: EventBus;
  conversationID?: string;
  delegationID?: string;
  guardianDecisionID?: string;
  heartbeatID?: string;
  legacyBypassReason?: string;
  source?: string;
};

type SafeActionInput = PiActionRequest & { execute: () => unknown; resultForAudit?: (result: unknown) => unknown };

const LIGHTWEIGHT_READ_ACTIONS = new Set([
  "repo.read_excerpt",
  "repo.search",
  "repo.tree",
  "sdk.read",
  "sdk.grep",
  "sdk.find",
  "sdk.ls"
]);

export function executeSafePiAction(db: RunnerDatabase, context: PiActionContext, input: SafeActionInput) {
  if (LIGHTWEIGHT_READ_ACTIONS.has(input.actionType)) {
    return executeLightweightReadAction(db, context, input);
  }
  const gated = createGatedPiAction(db, context, input);
  if ("result" in gated) return gated.result;
  if (gated.decision.decision !== "execute" || gated.action.status !== "approved") {
    return actionResultFromRecord(gated.action);
  }
  return executePiActionWithAudit(db, context, gated.action, input.execute, input.resultForAudit);
}

/** 高频纯只读代码浏览工具：门禁通过时直接执行并单次落库，将 8 次 SQLite 写事务降为 1 次，缓解双进程写锁竞争。 */
function executeLightweightReadAction(db: RunnerDatabase, context: PiActionContext, input: SafeActionInput) {
  const envelope = actionEnvelope(input, context);
  const key = actionRecordMetadata(input, context, envelope).idempotency_key;
  const replay = key ? getPiActionByIdempotencyKey(db, key) : null;
  if (replay && isReplay(replay)) return replayGateResult(replay).result;
  const preconditionFailure = cleanString(input.preconditionFailure);
  const decision = preconditionFailure === ""
    ? gatePiActionEnvelope(envelope, input.authorization ?? context.authorization)
    : { decision: "deny" as const, reason: `action precondition failed: ${preconditionFailure}` };
  if (decision.decision !== "execute") {
    const gated = createGatedPiAction(db, context, input);
    return "result" in gated ? gated.result : actionResultFromRecord(gated.action);
  }
  const resultForAudit = input.resultForAudit ?? identity;
  const recordOutcome = (status: "completed" | "failed", payload: unknown) => {
    const metadata = actionRecordMetadata(input, context, envelope);
    createPiAction(db, {
      id: crypto.randomUUID(),
      action_type: envelope.action_type,
      conversation_id: cleanString(input.conversationID) || cleanString(context.conversationID),
      delegation_id: cleanString(envelope.delegation_id),
      before_snapshot_json: metadata.before_snapshot_json,
      expected_state_json: metadata.expected_state_json,
      gate_decision: "execute",
      gate_reason: decision.reason,
      guardian_decision_id: cleanString(envelope.guardian_decision_id),
      heartbeat_id: cleanString(envelope.heartbeat_id),
      idempotency_key: metadata.idempotency_key,
      issue_id: envelope.issue_id ?? 0,
      lease_expires_at: cleanString(input.payload.lease_expires_at) || metadata.lease_expires_at,
      lease_key: metadata.lease_key,
      legacy_bypass_reason: metadata.legacy_bypass_reason,
      payload_json: JSON.stringify(envelope.payload),
      project_id: cleanString(envelope.project_id),
      rationale: cleanString(envelope.rationale),
      requires_confirmation: 0,
      result_json: JSON.stringify(payload ?? null),
      risk_level: envelope.risk_level,
      source: envelope.source,
      status
    });
  };
  try {
    const result = input.execute();
    if (isPromiseLike(result)) {
      return Promise.resolve(result).then(
        (resolved) => { recordOutcome("completed", resultForAudit(resolved)); return resolved; },
        (error) => { recordOutcome("failed", { error: safeError(error) }); throw error; }
      );
    }
    recordOutcome("completed", resultForAudit(result));
    return result;
  } catch (error) {
    recordOutcome("failed", { error: safeError(error) });
    throw error;
  }
}

export function createPendingPiAction(
  db: RunnerDatabase,
  context: PiActionContext,
  input: PiActionRequest,
  execute?: (action: PiAction) => unknown
) {
  const gated = createGatedPiAction(db, context, input);
  if ("result" in gated) return gated.result;
  if (gated.decision.decision === "execute" && gated.action.status === "approved" && execute) {
    const execution = executePiActionWithAudit(db, context, gated.action, () => execute(gated.action));
    if (isPromiseLike(execution)) {
      return Promise.resolve(execution)
        .then(() => actionResultFromRecord(requireStoredPiAction(db, gated.action.id)));
    }
    return actionResultFromRecord(requireStoredPiAction(db, gated.action.id));
  }
  return actionResultFromRecord(gated.action);
}

function createGatedPiAction(
  db: RunnerDatabase,
  context: PiActionContext,
  input: PiActionRequest
): { action: PiAction; decision: PiGateDecision } | { result: ReturnType<typeof actionResultFromRecord> } {
  const envelope = actionEnvelope(input, context);
  const key = actionRecordMetadata(input, context, envelope).idempotency_key;
  const replay = key ? getPiActionByIdempotencyKey(db, key) : null;
  if (replay && isReplay(replay)) return replayGateResult(replay);
  const preconditionFailure = cleanString(input.preconditionFailure);
  const decision = preconditionFailure === ""
    ? gatePiActionEnvelope(envelope, input.authorization ?? context.authorization)
    : { decision: "deny" as const, reason: `action precondition failed: ${preconditionFailure}` };
  if (decision.decision === "deny") {
    const result = replayDeniedAction(db, cleanString(input.conversationID) || cleanString(context.conversationID), envelope);
    if (result) return { result };
  }
  const candidate = createPiActionRecord(db, context, input, envelope);
  if (isReplay(candidate)) return replayGateResult(candidate);
  recordPiActionAuditEvent(db, candidate, "candidate", { actor: "pi", payload: envelope });
  return { action: persistGateDecision(db, context, candidate, decision), decision };
}

function persistGateDecision(
  db: RunnerDatabase,
  context: PiActionContext,
  action: PiAction,
  decision: PiGateDecision
): PiAction {
  const nextStatus = gateStatus(decision.decision);
  const result = { ...actionResult(action.id, { ...action, status: nextStatus }), decision: decision.decision };
  const next = updatePiAction(db, action.id, {
    gate_decision: decision.decision,
    gate_reason: decision.reason,
    result_json: JSON.stringify(result),
    lease_expires_at: decision.decision === "ask"
      ? piActionApprovalExpiresAt(action.created_at, action.lease_expires_at)
      : action.lease_expires_at,
    status: nextStatus
  });
  recordPiActionAuditEvent(db, next, "gate_decision", {
    actor: "gate", decision: decision.decision, reason: decision.reason, result
  });
  if (decision.decision === "ask") recordPendingApproval(db, context, next, decision.reason);
  publishGateEvent(context.bus, decision.decision, next);
  return next;
}

function recordPendingApproval(
  db: RunnerDatabase,
  context: PiActionContext,
  action: PiAction,
  reason: string
): void {
  recordPiActionAuditEvent(db, action, "pending_approval", { actor: "gate", decision: "ask", reason });
  publishPiActionEvent(context.bus, "pi.action_pending", action);
}

function executePiActionWithAudit(
  db: RunnerDatabase,
  context: PiActionContext,
  action: PiAction,
  execute: () => unknown,
  resultForAudit: (result: unknown) => unknown = identity
) {
  const executing = updatePiAction(db, action.id, { status: "executing" });
  recordPiActionAuditEvent(db, executing, "execution_started", { actor: "gate", decision: "execute" });
  publishPiActionEvent(context.bus, "pi.action_executing", executing);
  try {
    const result = execute();
    if (isPromiseLike(result)) {
      return Promise.resolve(result)
        .then((resolved) => completePiActionExecution(db, context, action.id, resolved, resultForAudit))
        .catch((error) => failPiActionExecution(db, context, action.id, error));
    }
    return completePiActionExecution(db, context, action.id, result, resultForAudit);
  } catch (error) {
    return failPiActionExecution(db, context, action.id, error);
  }
}

function completePiActionExecution(
  db: RunnerDatabase,
  context: PiActionContext,
  actionID: string,
  result: unknown,
  resultForAudit: (result: unknown) => unknown
) {
  const auditResult = resultForAudit(result);
  const completed = updatePiAction(db, actionID, {
    result_json: JSON.stringify(auditResult ?? null),
    status: "completed"
  });
  recordPiActionAuditEvent(db, completed, "execution_result", { actor: "executor", result: auditResult });
  publishPiActionEvent(context.bus, "pi.action_completed", completed);
  return result;
}

function failPiActionExecution(
  db: RunnerDatabase,
  context: PiActionContext,
  actionID: string,
  error: unknown
): never {
  const failed = updatePiAction(db, actionID, {
    result_json: JSON.stringify({ error: safeError(error) }),
    status: "failed"
  });
  recordPiActionAuditEvent(db, failed, "execution_error", { actor: "executor", error: safeError(error) });
  publishPiActionEvent(context.bus, "pi.action_failed", failed);
  throw error;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return value !== null && typeof value === "object" && "then" in value &&
    typeof (value as { then?: unknown }).then === "function";
}

function createPiActionRecord(
  db: RunnerDatabase,
  context: PiActionContext,
  input: PiActionRequest,
  envelope: PiActionEnvelope
): PiAction {
  const metadata = actionRecordMetadata(input, context, envelope);
  return createPiAction(db, {
    id: crypto.randomUUID(),
    action_type: envelope.action_type,
    conversation_id: cleanString(input.conversationID) || cleanString(context.conversationID),
    delegation_id: cleanString(envelope.delegation_id),
    before_snapshot_json: metadata.before_snapshot_json,
    expected_state_json: metadata.expected_state_json,
    guardian_decision_id: cleanString(envelope.guardian_decision_id),
    heartbeat_id: cleanString(envelope.heartbeat_id),
    idempotency_key: metadata.idempotency_key,
    issue_id: envelope.issue_id ?? 0,
    lease_expires_at: cleanString(input.payload.lease_expires_at) || metadata.lease_expires_at,
    lease_key: metadata.lease_key,
    legacy_bypass_reason: metadata.legacy_bypass_reason,
    payload_json: JSON.stringify(envelope.payload),
    project_id: cleanString(envelope.project_id),
    rationale: cleanString(envelope.rationale),
    requires_confirmation: envelope.requires_confirmation ? 1 : 0,
    risk_level: envelope.risk_level,
    source: envelope.source,
    status: "candidate"
  });
}

function actionEnvelope(
  input: PiActionRequest,
  context: PiActionContext
): PiActionEnvelope {
  return normalizePiActionEnvelope({
    action_type: input.actionType,
    delegation_id: cleanString(context.delegationID),
    goal_id: cleanString(input.goalID ?? input.goal_id),
    guardian_decision_id: cleanString(input.guardianDecisionID) || cleanString(context.guardianDecisionID),
    heartbeat_id: cleanString(context.heartbeatID),
    idempotency_key: cleanString(input.idempotencyKey),
    issue_id: input.issueID ?? 0,
    payload: input.payload,
    project_id: cleanString(input.projectID),
    rationale: cleanString(input.rationale),
    requires_confirmation: input.riskOverride?.requiresConfirmation,
    risk_level: input.riskOverride?.riskLevel,
    source: cleanString(context.source) || "pi_tool"
  });
}

function requireStoredPiAction(db: RunnerDatabase, id: string): PiAction {
  const action = getPiAction(db, id);
  if (!action) throw new Error("PI action missing after execution");
  return action;
}

function replayGateResult(action: PiAction): { action: PiAction; decision: PiGateDecision } {
  return {
    action,
    decision: {
      decision: decisionFromAction(action),
      reason: action.gate_reason || "idempotent PI action replay"
    }
  };
}

function isReplay(action: PiAction): boolean {
  return action.status !== "candidate" || action.gate_decision !== "";
}

function decisionFromAction(action: PiAction): PiActionDecision {
  if (action.gate_decision === "execute" || action.gate_decision === "ask" ||
    action.gate_decision === "deny" || action.gate_decision === "snooze") {
    return action.gate_decision;
  }
  if (action.status === "denied") return "deny";
  if (action.status === "snoozed") return "snooze";
  if (action.status === "pending") return "ask";
  return "execute";
}

function gateStatus(decision: PiActionDecision): string {
  if (decision === "execute") return "approved";
  if (decision === "ask") return "pending";
  if (decision === "snooze") return "snoozed";
  return "denied";
}

function safeError(error: unknown): string {
  return error instanceof Error ? error.message : "action failed";
}

function identity(value: unknown): unknown {
  return value;
}
