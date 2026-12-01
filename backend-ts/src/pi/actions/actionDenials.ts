import type { RunnerDatabase } from "../../db/database.ts";
import { getPiAction } from "../../db/repositories/pi.ts";
import type { PiActionEnvelope } from "./actionGate.ts";
import { stableJson } from "./actionRecordMetadata.ts";
import { actionResultFromRecord, DENIED_ACTION_RETRY_ADVICE } from "./actionResults.ts";

export const MAX_CONVERSATION_DENIED_ACTIONS = 20;

/** Called only after the current gate denies: changed authorizations can still execute. */
export function replayDeniedAction(db: RunnerDatabase, conversationID: string, envelope: PiActionEnvelope): ReturnType<typeof actionResultFromRecord> | undefined {
  if (!conversationID) return;
  const denied = db.sqlite.query<{ id: string; action_type: string; issue_id: number; project_id: string; payload_json: string }, [string]>(`
    select id,action_type,issue_id,project_id,payload_json from pi_actions
    where conversation_id=? and status='denied' order by created_at asc,id asc
  `).all(conversationID);
  const payload = stableJson(envelope.payload);
  for (const row of denied) {
    if (row.action_type !== envelope.action_type || row.issue_id !== (envelope.issue_id ?? 0) || row.project_id !== (envelope.project_id ?? "")) continue;
    try {
      if (stableJson(JSON.parse(row.payload_json)) === payload) {
        const previous = getPiAction(db, row.id);
        if (previous) return actionResultFromRecord(previous);
      }
    } catch { /* A malformed historical payload cannot establish identity. */ }
  }
  if (denied.length < MAX_CONVERSATION_DENIED_ACTIONS) return;
  // No stored Action exists for this request: never invent or reuse another request's id.
  return {
    action_id: "", action_type: envelope.action_type, issue_id: envelope.issue_id ?? 0,
    requires_confirmation: envelope.requires_confirmation, risk_level: envelope.risk_level,
    status: "denied", decision: "deny", gate_reason: "conversation denied action limit reached",
    guardian_decision_id: envelope.guardian_decision_id ?? "", idempotency_key: envelope.idempotency_key ?? "",
    retry_advice: DENIED_ACTION_RETRY_ADVICE()
  };
}
