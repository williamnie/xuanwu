import type { RunnerDatabase } from "../../db/database.ts";
import { getActionProposal, getPiAction, getPiActionByIdempotencyKey, type ActionProposalAction, type ActionProposalRecord, type PiAction } from "../../db/repositories/pi.ts";
import { createPendingPiAction, recordPiActionAuditEvent, type PiActionContext, type PiActionRequest } from "../../pi/actions/actionEngine.ts";

/** 这些单动作提案延后确认；重试还需逐次核对是否有已执行的副作用。 */
export function retryableProposal(proposal: ActionProposalRecord): boolean {
  const action = proposal.actions[0];
  return proposal.actions.length === 1 && !!action &&
    (action.type === "skill.run" || action.type === "reminder.create" || (action.type === "issue.create" && !Array.isArray(action.payload.batch_items)));
}

function noCreationSurvived(db: RunnerDatabase, failed: PiAction, proposal: ActionProposalRecord): boolean {
  if (failed.action_type === "skill.run") {
    return !!db.sqlite.query(`select 1 from pi_action_events where action_id=? and actor='skill_runtime'
      and event_type='skill_runtime.completed' and decision='failed' and json_valid(payload_json)
      and json_extract(payload_json,'$.retry_safe')=1 limit 1`).get(failed.id);
  }
  let payload: Record<string, unknown>;
  try { payload = JSON.parse(failed.payload_json); } catch { return false; }
  if (failed.action_type === "issue.create" && !Array.isArray(payload.batch_items)) {
    // issueCreatePayload always embeds this trace. Missing legacy trace cannot prove absence.
    if (typeof payload.source_excerpt !== "string" || !payload.source_excerpt.split("\n").includes(`proposal:${proposal.id}`)) return false;
    return !db.sqlite.query("select 1 from issues where source_excerpt=? limit 1").get(payload.source_excerpt);
  }
  if (failed.action_type === "reminder.create") {
    // The automation and reminder are one transaction. Also guard legacy/partially repaired data.
    return !db.sqlite.query("select 1 from pi_reminders where pi_action_id=? limit 1").get(failed.id) &&
      !db.sqlite.query("select 1 from automation_definitions where idempotency_namespace=? limit 1").get(`reminder:${failed.id}`);
  }
  return false;
}

/** Deterministic retry chain: concurrent approvals share a generation; automatic calls never allocate one. */
export function createProposalPiAction(
  db: RunnerDatabase, context: PiActionContext, request: PiActionRequest,
  proposal: ActionProposalRecord, action: ActionProposalAction, automatic: boolean, actor: string
): { action_id?: string } {
  return db.transaction(() => {
    const base = `action-proposal:${proposal.id}:${action.id}`;
    let key = base;
    let previous = getPiActionByIdempotencyKey(db, key);
    while (previous) {
      const nextKey = `${base}:retry:${previous.id}`;
      const next = getPiActionByIdempotencyKey(db, nextKey);
      if (!next) break;
      key = nextKey;
      previous = next;
    }
    const retry = !automatic && proposal.status === "proposed" &&
      getActionProposal(db, proposal.id)?.status === "proposed" && retryableProposal(proposal) &&
      previous?.status === "failed" && previous.action_type === action.type && noCreationSurvived(db, previous, proposal);
    if (retry) key = `${base}:retry:${previous!.id}`;
    const created = createPendingPiAction(db, context, { ...request, idempotencyKey: key }) as { action_id?: string };
    if (retry && created.action_id) {
      recordPiActionAuditEvent(db, getPiAction(db, created.action_id)!, "proposal_retry", {
        actor, reason: "manual retry after failed local creation",
        payload: { retry_of: previous!.id, proposal_id: proposal.id, action_id: action.id }
      });
    }
    return created;
  }).immediate();
}
