import type { RunnerDatabase } from "../db/database.ts";
import { createContextBundle } from "../db/repositories/contextBundles.ts";
import { createAttentionInboxItem, createIntakeRun } from "../db/repositories/intakeRuns.ts";
import { READ_AT, insertRequired } from "./readApiFixture.ts";

export function seedReadAttention(db: RunnerDatabase, count: number) {
  if (!count) return;
  const time = new Date(READ_AT);
  const bundle = createContextBundle(db, { source: "read", reason: "Read attention fixture", trigger: "manual",
    created_by: "system", event_refs: [1], window: { from: READ_AT, to: READ_AT } }, time);
  const run = createIntakeRun(db, { bundle_id: bundle.id, skill_id: "read", status: "succeeded" }, time);
  db.transaction(() => {
    for (let id = 1; id <= count; id++) {
      const key = String(id).padStart(6,"0"), actionID = `gate-${key}`, guardianID = `alert-${key}`, approvalID = `approval-${key}`;
      const inbox = createAttentionInboxItem(db, { bundle_id: bundle.id, intake_run_id: run.id,
        source: "read", primary_intent: "input", title: `Input ${id}`, summary: `Need input ${id}`,
        confidence: 1, suggested_actions: [], evidence_refs: [`external_event:${id}`], schema_item: { issue_id: id, project_id: "read" }, status: "new" }, time);
      insertRequired(db, "pi_guardian_alerts", { id: guardianID, issue_id: id, project_id: "read",
        alert_type: "automation_dead_letter", severity: "urgent", status: "open", message: `Alert ${id}`,
        evidence_json: "[]", ui_visible: 1, retry_count: 3, max_retry_count: 3, created_at: READ_AT, updated_at: READ_AT });
      insertRequired(db, "pi_approval_requests", { approval_id: approvalID, issue_id: id, project_id: "read",
        provider: "codex", session_id: `approval-session-${key}`, provider_approval_id: approvalID,
        status: "pending", request_type: "permission", summary: `Approval ${id}`, created_at: READ_AT, updated_at: READ_AT });
      const session = `gate-session-${key}`;
      if (id % 4 === 0) insertRequired(db, "agent_sessions", { session_key: session, provider: "codex", provider_session_id: session,
        project_id: "read", issue_id: id, status: "closed", created_at: READ_AT, updated_at: READ_AT });
      insertRequired(db, "pi_actions", { id: actionID, issue_id: id % 4 === 0 ? 0 : id, project_id: "read",
        action_type: id % 4 === 2 ? "issue.retry" : "no_action", status: id % 4 === 3 ? "snoozed" : "pending",
        snoozed_until: id % 4 === 3 ? "2099-01-01T00:00:00.000Z" : "", gate_decision: "ask", gate_reason: "read_fixture",
        payload_json: JSON.stringify(id % 4 === 0 ? { provider_session_id: session } : { issue_id: id }),
        rationale: `Gate action ${id}`, risk_level: "low", created_at: READ_AT, updated_at: READ_AT });
      const state = id % 3 === 0 ? "sent" : id % 3 === 1 ? "failed" : "pending";
      db.sqlite.run("update sync_outbox set status=? where id=?", [state, id]);
      insertRequired(db, "pi_notification_intents", { id: `gate-notice-${key}`, idempotency_key: `gate-notice-${key}`,
        issue_id: id, project_id: "read", source_event_id: actionID, kind: "pi_action_pending", state,
        error: state === "failed" ? "fixture_delivery_failed" : "", sent_outbox_id: id, created_at: READ_AT, updated_at: READ_AT });
      insertRequired(db, "pi_action_proposals", { id: `read-proposal-${key}`, source_item_ids_json: JSON.stringify([`attention_inbox_item:${inbox.id}`]),
        status: "rejected", actions_json: JSON.stringify([{ type: "no_action", payload: { reason: "fixture" }, risk: "low" }]), summary: `Proposal ${id}`, target_hints_json: JSON.stringify([{ context: "p".repeat(16000) }]),
        confidence: 1, created_at: READ_AT, updated_at: READ_AT });
      for (const [authority, local] of [["attention_inbox_items", String(inbox.id)], ["pi_guardian_alerts", guardianID],
        ["pi_approval_requests", approvalID], ["pi_actions", actionID]]) {
        const attentionID = `xw:attention:${authority}:${local}`;
        for (const revision of [1,2]) {
          const at = new Date(time.getTime() + revision*1000).toISOString(), eventID = `command:${authority}:${local}:${revision}`;
          db.sqlite.run("insert into attention_command_events(event_id,attention_id,revision,action,snoozed_until,audit_json,created_at) values(?,?,?,'escalate','',?,?)", [
            eventID, attentionID, revision, JSON.stringify({ actor: { id: "read", kind: "system" }, correlation_id: "read-fixture", event_id: eventID,
              gate: { authority: "deterministic_policy", decision: "allow", policy_ref: "fixture" }, occurred_at: at, reason: "Read fixture escalation" }), at]);
        }
      }
      const review = { id: `review-${id}`, issue_id: id, kind: "acceptance", status: "open", revision: 1,
        question: `Review ${id}`, created_at: READ_AT, origin_run_id: `read-${id}-2`, acceptance_summary: [], evidence_refs: [], excluded_scope: [] };
      db.sqlite.run("insert into issue_events(issue_id,type,payload,created_at) values(?,'issue.human_review_requested.v1',?,?)", [id,JSON.stringify(review),READ_AT]);
      db.sqlite.run("insert into issue_events(issue_id,type,payload,created_at) values(?,'issue.pi_acceptance_completed.v1',?,?)", [id,JSON.stringify({ attempt:1,project_id:"read",decision:"done" }),READ_AT]);
    }
  })();
}
