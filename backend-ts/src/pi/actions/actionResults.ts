import type { PiAction } from "../../db/repositories/pi.ts";
import { bt } from "../../i18n/text.ts";

export const DENIED_ACTION_RETRY_ADVICE = () => (bt("b.pi.actions.actionResults.1"));

export function actionResult(id: string, action: Pick<PiAction, "action_type" | "issue_id" | "requires_confirmation" | "risk_level" | "status">) {
  return {
    action_id: id,
    action_type: action.action_type,
    issue_id: action.issue_id,
    requires_confirmation: action.requires_confirmation === 1,
    risk_level: action.risk_level,
    status: action.status
  };
}

export function actionResultFromRecord(action: PiAction) {
  return {
    ...actionResult(action.id, action),
    decision: action.gate_decision,
    gate_reason: action.gate_reason,
    guardian_decision_id: action.guardian_decision_id,
    idempotency_key: action.idempotency_key,
    ...completedResult(action),
    ...(action.status === "denied" ? { retry_advice: DENIED_ACTION_RETRY_ADVICE() } : {})
  };
}

function completedResult(action: PiAction): { result?: unknown } {
  if (action.status !== "completed") return {};
  try {
    return { result: JSON.parse(action.result_json || "null") as unknown };
  } catch {
    return {};
  }
}

