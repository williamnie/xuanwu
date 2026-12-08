import type { RunnerDatabase } from "../../database.ts";
import { buildFilter, getByID, listRows, now, requiredString, type PatchInput } from "./common.ts";
import { placeholders } from "../../sql.ts";
import { optionalString, cleanString } from "../../../util/values.ts";
import { integerRow as integerValue } from "../imReplyOutboxSupport.ts";
import { requiredJsonString as jsonText } from "../contextBundles.ts";

export type PiHeartbeatRun = {
  id: string; kind: string; project_id: string; delegation_id: string; status: string;
  trigger: string; started_at: string; finished_at: string; next_tick_at: string;
  error: string; signals_json: string; policy_json: string; action_plan_json: string;
  result_json: string; created_at: string; updated_at: string;
};
type PiHeartbeatControl = {
  scope_type: string; scope_id: string; paused: number; reason: string; updated_at: string;
};
export type PiDelegation = {
  id: string; project_id: string; title: string; status: string; intent_json: string;
  authorization_json: string; scope_json: string; starts_at: string; expires_at: string;
  allowed_actions_json: string; forbidden_actions_json: string; allowed_mcp_capabilities_json: string;
  allowed_skill_intents_json: string; audit_source: string; next_heartbeat_at: string; last_heartbeat_at: string;
  created_at: string; updated_at: string;
};

type PiHeartbeatRunInput = PatchInput<PiHeartbeatRun>;
type PiHeartbeatFilter = { delegationId?: string; heartbeatId?: string; kind?: string; projectId?: string; status?: string };
type PiHeartbeatControlScope = { reason?: string; scopeId?: string; scopeType: string };

const RUN_TABLE = "pi_heartbeat_runs";
const CONTROL_TABLE = "pi_heartbeat_controls";
const RUN_COLUMNS = `id, kind, project_id, delegation_id, status, trigger, started_at,
  finished_at, next_tick_at, error, signals_json, policy_json, action_plan_json,
  result_json, created_at, updated_at`;
const CONTROL_COLUMNS = `scope_type, scope_id, paused, reason, updated_at`;

export function createPiHeartbeatRun(db: RunnerDatabase, input: PiHeartbeatRunInput): PiHeartbeatRun {
  const record = normalizeRunCreate(input);
  db.sqlite.run(`insert into ${RUN_TABLE} (${RUN_COLUMNS}) values (${placeholders(16)})`, [
    record.id, record.kind, record.project_id, record.delegation_id, record.status,
    record.trigger, record.started_at, record.finished_at, record.next_tick_at, record.error,
    record.signals_json, record.policy_json, record.action_plan_json, record.result_json,
    record.created_at, record.updated_at
  ]);
  return mustGetPiHeartbeatRun(db, record.id);
}

function getPiHeartbeatRun(db: RunnerDatabase, id: string): PiHeartbeatRun | null {
  return getByID(db, RUN_TABLE, RUN_COLUMNS, id, mapHeartbeatRun);
}

export function listPiHeartbeatRuns(db: RunnerDatabase, filter: PiHeartbeatFilter = {}): PiHeartbeatRun[] {
  return listRows(db, RUN_TABLE, RUN_COLUMNS, mapHeartbeatRun, buildFilter([
    ["id=?", filter.heartbeatId], ["kind=?", filter.kind], ["project_id=?", filter.projectId],
    ["delegation_id=?", filter.delegationId], ["status=?", filter.status]
  ], "started_at desc, id desc"));
}

export function pausePiHeartbeat(db: RunnerDatabase, input: PiHeartbeatControlScope): PiHeartbeatControl {
  return writeHeartbeatControl(db, input, 1);
}

export function isPiHeartbeatPaused(db: RunnerDatabase, input: Omit<PiHeartbeatControlScope, "reason">): boolean {
  return getHeartbeatControl(db, normalizeScope(input))?.paused === 1;
}

function writeHeartbeatControl(db: RunnerDatabase, input: PiHeartbeatControlScope, paused: number): PiHeartbeatControl {
  const scope = normalizeScope(input);
  const timestamp = now();
  db.sqlite.run(`insert into ${CONTROL_TABLE} (${CONTROL_COLUMNS}) values (?, ?, ?, ?, ?)
    on conflict(scope_type, scope_id) do update set paused=excluded.paused,
      reason=excluded.reason, updated_at=excluded.updated_at`,
    [scope.scopeType, scope.scopeId, paused, cleanString(input.reason), timestamp]);
  return getHeartbeatControl(db, scope) ?? missingControl(scope);
}

function getHeartbeatControl(db: RunnerDatabase, scope: ReturnType<typeof normalizeScope>): PiHeartbeatControl | null {
  const row = db.sqlite.query<Record<string, unknown>, [string, string]>(
    `select ${CONTROL_COLUMNS} from ${CONTROL_TABLE} where scope_type=? and scope_id=?`
  ).get(scope.scopeType, scope.scopeId);
  return row ? mapControl(row) : null;
}

function normalizeRunCreate(input: PiHeartbeatRunInput): PiHeartbeatRun {
  const timestamp = now();
  return {
    id: cleanString(input.id) || crypto.randomUUID(),
    kind: cleanString(input.kind) || "project",
    project_id: cleanString(input.project_id),
    delegation_id: cleanString(input.delegation_id),
    status: cleanString(input.status) || "running",
    trigger: cleanString(input.trigger),
    started_at: cleanString(input.started_at) || timestamp,
    finished_at: cleanString(input.finished_at),
    next_tick_at: cleanString(input.next_tick_at),
    error: cleanString(input.error),
    signals_json: jsonText(input.signals_json, "{}"),
    policy_json: jsonText(input.policy_json, "{}"),
    action_plan_json: jsonText(input.action_plan_json, "[]"),
    result_json: jsonText(input.result_json, "{}"),
    created_at: timestamp,
    updated_at: timestamp
  };
}

function mapHeartbeatRun(row: Record<string, unknown>): PiHeartbeatRun {
  return {
    id: requiredString(row.id, "pi_heartbeat_runs.id"), kind: requiredString(row.kind, "pi_heartbeat_runs.kind"),
    project_id: optionalString(row.project_id), delegation_id: optionalString(row.delegation_id),
    status: requiredString(row.status, "pi_heartbeat_runs.status"), trigger: optionalString(row.trigger),
    started_at: requiredString(row.started_at, "pi_heartbeat_runs.started_at"),
    finished_at: optionalString(row.finished_at), next_tick_at: optionalString(row.next_tick_at),
    error: optionalString(row.error), signals_json: optionalString(row.signals_json),
    policy_json: optionalString(row.policy_json), action_plan_json: optionalString(row.action_plan_json),
    result_json: optionalString(row.result_json), created_at: requiredString(row.created_at, "pi_heartbeat_runs.created_at"),
    updated_at: requiredString(row.updated_at, "pi_heartbeat_runs.updated_at")
  };
}

function mapControl(row: Record<string, unknown>): PiHeartbeatControl {
  return {
    scope_type: requiredString(row.scope_type, "scope_type"), scope_id: optionalString(row.scope_id),
    paused: integerValue(row.paused, "paused"), reason: optionalString(row.reason),
    updated_at: requiredString(row.updated_at, "updated_at")
  };
}

function normalizeScope(input: Omit<PiHeartbeatControlScope, "reason">): { scopeId: string; scopeType: string } {
  return { scopeId: cleanString(input.scopeId), scopeType: requiredString(input.scopeType, "scopeType") };
}

function mustGetPiHeartbeatRun(db: RunnerDatabase, id: string): PiHeartbeatRun {
  const run = getPiHeartbeatRun(db, id);
  if (!run) throw new Error("PI heartbeat run missing after write");
  return run;
}

function missingControl(scope: ReturnType<typeof normalizeScope>): PiHeartbeatControl {
  return { scope_type: scope.scopeType, scope_id: scope.scopeId, paused: 0, reason: "", updated_at: "" };
}
