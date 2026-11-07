import { PI_READ_ONLY_ACTION_TYPES } from "../../pi/actions/actionGate.ts";

export type PruneRule = {
  name: string;
  table: string;
  key: string;
  where: string;
  bytes: string;
  update?: string;
};

const readTypes = PI_READ_ONLY_ACTION_TYPES.map((type) => `'${type.replaceAll("'", "''")}'`).join(",");
const omitted = `json_object('omitted','retention','bytes',length(cast(result_json as blob)),
  'note','只读结果已超过保留期，需要时请重新查询')`;
const method = "json_extract(case when json_valid(payload) then payload else '{}' end,'$.raw_method')";
const itemType = "json_extract(case when json_valid(payload) then payload else '{}' end,'$.payload.item_type')";
const terminalType = "json_extract(case when json_valid(payload) then payload else '{}' end,'$.type')";

export function pruneRules(cutoff: string, debugCutoff: string, guardianCutoff: string): PruneRule[] {
  // Cutoffs are validated, normalized ISO timestamps, never caller-provided SQL.
  const older = (column: string, date: string) => `julianday(${column}) < julianday('${date}')`;
  return [
    {
      name: "issue_log_history", table: "issue_events", key: "id", bytes: "length(cast(payload as blob))",
      where: `type='issue.log' and ${older("created_at", cutoff)}
        and exists (select 1 from issues where issues.id=issue_events.issue_id and status in ('done','cancelled','failed'))
        and not coalesce((${method}='item/completed' and ${itemType}='agentMessage')
          or ${method} in ('turn/completed','error','protocol/error')
          or substr(${method},1,7)='result.' or ${terminalType} in ('done','error'),0)`
    },
    {
      name: "pi_action_results", table: "pi_actions", key: "id", bytes: "length(cast(result_json as blob))",
      where: `action_type in (${readTypes}) and ${older("updated_at", cutoff)} and length(result_json)>1024`,
      update: `result_json=${omitted}`
    },
    {
      name: "pi_execution_results", table: "pi_action_events", key: "id", bytes: "length(cast(result_json as blob))",
      where: `event_type='execution_result' and ${older("created_at", cutoff)} and length(result_json)>1024
        and exists (select 1 from pi_actions a where a.id=pi_action_events.action_id and a.action_type in (${readTypes}))`,
      update: `result_json=${omitted}`
    },
    {
      name: "pi_debug_snapshots", table: "pi_action_events", key: "id",
      bytes: "length(cast(payload_json as blob))+length(cast(result_json as blob))",
      where: `${older("created_at", debugCutoff)} and event_type in
        ('runtime_tool_registry_snapshot','runtime_resource_snapshot','runtime_context_projected')`
    },
    {
      name: "pi_context_budgets", table: "pi_action_events", key: "id",
      bytes: "length(cast(payload_json as blob))+length(cast(result_json as blob))",
      where: `${older("created_at", debugCutoff)} and event_type='runtime_context_budget_observed'
        and id <> (select max(latest.id) from pi_action_events latest
          where latest.event_type='runtime_context_budget_observed' and latest.conversation_id=pi_action_events.conversation_id)`
    },
    {
      name: "pi_audit_history", table: "pi_action_events", key: "id",
      bytes: "length(cast(payload_json as blob))+length(cast(result_json as blob))",
      // compatibility.legacy_used.v1 is retained for compatibility usage reporting.
      where: `${older("created_at", cutoff)} and event_type in ('tool_call_audit','candidate','gate_decision',
        'execution_started','execution_result','execution_error','pending_approval')`
    },
    {
      name: "guardian_consumed_payloads", table: "pi_guardian_event_inbox", key: "id",
      bytes: "length(cast(normalized_payload_json as blob))",
      where: `status='consumed' and consumed_at<>'' and ${older("consumed_at", guardianCutoff)} and normalized_payload_json<>'{}'`,
      update: "normalized_payload_json='{}'"
    },
    orphanProjectionRule
  ];
}

export const orphanPayloadRule: PruneRule = {
  name: "orphan_projection_payloads", table: "event_summary_projection_payloads", key: "payload_ref",
  bytes: "length(cast(summary_payload as blob))",
  where: "not exists (select 1 from event_summary_projection_compact c where c.payload_ref=event_summary_projection_payloads.payload_ref)"
};

export const orphanProjectionRule: PruneRule = {
  name: "orphan_projection_rows", table: "event_summary_projection_compact", key: "source_event_id",
  bytes: ["source_event_id", "issue_id", "project_ref", "run_ref", "event_type_ref", "payload_ref",
    "source_payload_bytes", "source_sha256", "event_created_at"]
    .map((column) => `coalesce(length(cast(${column} as blob)),0)`).join("+"),
  where: "not exists (select 1 from issue_events e where e.id=event_summary_projection_compact.source_event_id)"
};
