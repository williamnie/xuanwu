import { seedReadAttention } from "./readAttentionFixture.ts";
import { openDatabase, type RunnerDatabase } from "../db/database.ts";
import { projectPendingEventSummaries } from "../events/eventSummaryProjector.ts";

export const READ_AT = "2026-11-06T00:00:00.000Z";
export async function seedReadApiDatabase(stateDir: string, count: number, payloadBytes = 128, attentionCount = 0): Promise<RunnerDatabase> {
  const db = await openDatabase({ stateDir });
  db.sqlite.run(`insert into projects(id,name,cwd,created_at,updated_at) values('read','Read fixture','/tmp/read-api-project',?,?)`, [READ_AT, READ_AT]);
  db.transaction(() => {
    for (let id = 1; id <= count; id++) {
      db.sqlite.run(`insert into issues(id,project_id,title,status,source_turn_id,source_excerpt,created_at,updated_at)
        values(?,'read',?,'done',?,?,?,?)`, [id, `Issue ${id}`, `external_event:${id}`, `issue:${id}`, READ_AT, READ_AT]);
      for (let attempt = 1; attempt <= 2; attempt++) {
        db.sqlite.run(`insert into issue_runs(id,issue_id,attempt,status,provider,started_at,ended_at)
          values(?,?,?,'succeeded','codex',?,?)`, [`read-${id}-${attempt}`, id, attempt, READ_AT, READ_AT]);
      }
      db.sqlite.run(`insert into pi_actions(id,project_id,issue_id,action_type,status,payload_json,result_json,heartbeat_id,created_at,updated_at)
        values(?,'read',?,'issue.read','completed',?,?,?, ?,?)`, [
        `read-${String(id).padStart(6, "0")}`, id, JSON.stringify({ issue_id: id }), JSON.stringify({ text: "x".repeat(payloadBytes) }), `hb-${id}`, READ_AT, READ_AT]);
      db.sqlite.run(`insert into pi_action_events(action_id,project_id,issue_id,event_type,result_json,created_at)
        values(?,'read',?,'execution_result',?,?)`, [`read-${String(id).padStart(6,"0")}`, id, JSON.stringify({ text: "y".repeat(payloadBytes) }), READ_AT]);
      db.sqlite.run(`insert into issue_supervisor_events(issue_id,project_id,event_type,decision,payload_json,created_at)
        values(?,'read','observed','none',?,?)`, [id, JSON.stringify({ text: "z".repeat(payloadBytes) }), READ_AT]);
      insertRequired(db, "external_events", { id, source: "read", provider: "read", external_id: `external-${id}`,
        dedupe_key: `dedupe-${id}`, event_type: "message", status: "pending", content: `Message ${id}`, received_at: READ_AT, occurred_at: READ_AT });
      insertRequired(db, "sync_outbox", { id, source: "read", external_event_id: id, issue_id: id,
        approval_action_id: `read-${String(id).padStart(6,"0")}`, content: `Reply ${id}`, status: "pending", created_at: READ_AT, updated_at: READ_AT });
      const evidence = evidenceFixture(id);
      for (const type of ["issue.verification_human_evidence.v1", "evidence.recorded.v1"]) {
        db.sqlite.run("insert into issue_events(issue_id,type,payload,created_at) values(?,?,?,?)", [id, type, JSON.stringify({ evidence }), READ_AT]);
      }
      db.sqlite.run("insert into issue_events(issue_id,type,payload,created_at) values(?,'issue.run_memory_injected.v1',?,?)", [id, JSON.stringify({ issue_run_id: `read-${id}-2`, prompt_section_token_estimate: 42 }), READ_AT]);
    }
    db.sqlite.run("update run_attempts set cost_json=?", [JSON.stringify({ money: { currency: "USD", amount_micros: 25 } })]);
  })();
  seedReadAttention(db, attentionCount);
  projectPendingEventSummaries(db, { maxBatches: 1000, batchSize: 500 });
  return db;
}
export function insertRequired(db: RunnerDatabase, table: string, input: Record<string, string | number>) {
  const row = { ...input };
  for (const column of db.sqlite.query<{ name: string; type: string; notnull: number; dflt_value: string | null }, []>(`pragma table_info(${table})`).all()) {
    if (column.notnull && column.dflt_value === null && !(column.name in row)) row[column.name] = /int/i.test(column.type) ? 0 : "";
  }
  const keys = Object.keys(row);
  db.sqlite.run(`insert into ${table}(${keys.join(",")}) values(${keys.map(() => "?").join(",")})`, Object.values(row));
}
function evidenceFixture(id: number) {
  return { schema_version: 1, id: `xw:evidence:issue_events:read-${id}`, work_id: `xw:work:issues:${id}`,
    run_id: `xw:run:issue_runs:read-${id}-2`, attempt_id: `xw:run:issue_runs:read-${id}-2~attempt:1`, revision: 0,
    kind: "test", status: "passed", created_at: READ_AT, observed_at: READ_AT, updated_at: READ_AT, completed_at: READ_AT,
    decisive_output: { summary: `Passed ${id}`, exit_code: 0, facts: { outcome: "passed" } }, artifact_refs: [],
    provenance: { assertion_origin: "tool_result", source_kind: "test_runner", source_ref: `fixture:${id}`, audit_event_ref: `fixture:${id}`, producer: { id: "read-fixture", kind: "runner" } },
    redaction: { status: "not_required", policy_ref: "evidence-redaction:v1", redacted_paths: [] } };
}
