import type { RunnerDatabase } from "../database.ts";
import { listAgentTurnsByRun } from "./agentTurns.ts";
import { jsonObject } from "./runProgressModel.ts";
import type { TurnTelemetry, TelemetryEvent } from "./runTelemetryModel.ts";

export const CODEX_FACT_EVENT = "run.provider_fact.v1";
export const CODEX_TELEMETRY_EVENT = "run.telemetry_started.v1";
const live = new WeakMap<RunnerDatabase, Map<string, Map<string, TurnTelemetry>>>();

export function liveRunTelemetry(db: RunnerDatabase, runID: string): Map<string, TurnTelemetry> {
  let runs = live.get(db);
  if (!runs) { runs = new Map(); live.set(db, runs); }
  let turns = runs.get(runID);
  if (!turns) { turns = new Map(); runs.set(runID, turns); }
  return turns;
}

export function usesCodexTelemetry(db: RunnerDatabase, runID: string): boolean {
  if (live.get(db)?.has(runID)) return true;
  return Boolean(db.sqlite.query(`select 1 from issue_events
    where type='run.telemetry_started.v1' and json_valid(payload)
      and json_extract(payload, '$.issue_run_id')=? limit 1`).get(runID));
}

export function readCodexTelemetry(db: RunnerDatabase, runID: string): TurnTelemetry[] | null {
  if (!usesCodexTelemetry(db, runID)) return null;
  const turns = new Map<string, TurnTelemetry>();
  const rows = db.sqlite.query<{ id: string; progress_json: string }, [string]>(`select id, progress_json
    from agent_turns where run_id=? and origin='core_run' and provider='codex'
    and status<>'running' order by started_at, id`).all(runID);
  for (const row of rows) {
    const snapshot = jsonObject(row.progress_json);
    if (snapshot.version === 1) turns.set(row.id, snapshot as TurnTelemetry);
  }
  for (const [id, snapshot] of live.get(db)?.get(runID) ?? []) turns.set(id, snapshot);
  return [...turns.values()];
}

export function readCodexFacts(db: RunnerDatabase, runID: string): TelemetryEvent[] {
  return db.sqlite.query<TelemetryEvent, [string]>(`select id, issue_id, type, payload, created_at
    from issue_events where type='run.provider_fact.v1' and json_valid(payload)
    and json_extract(payload, '$.issue_run_id')=? order by id`).all(runID);
}

export function persistTurnTelemetry(db: RunnerDatabase, runID: string, id: string, snapshot: TurnTelemetry): void {
  const result = db.sqlite.run(`update agent_turns set progress_json=?
    where id=? and run_id=? and origin='core_run' and provider='codex'`, [JSON.stringify(snapshot), id, runID]);
  if (result.changes === 0) throw new Error(`missing Codex turn for progress snapshot: ${id}`);
}

export function releaseTurnTelemetry(db: RunnerDatabase, runID: string, id: string): void {
  const turns = live.get(db)?.get(runID);
  turns?.delete(id);
  if (turns?.size === 0) live.get(db)?.delete(runID);
}

export function codexRecentEvents(db: RunnerDatabase, runID: string): TelemetryEvent[] {
  const turns = readCodexTelemetry(db, runID) ?? [];
  const recent = turns.flatMap(turn => turn.recent);
  // Facts already represented in the bounded turn summary have the same occurrence key.
  const keys = new Set(recent.map(row => row.payload));
  for (const row of readCodexFacts(db, runID)) {
    if (!keys.has(row.payload)) recent.push(row);
  }
  return recent.sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id);
}

export function codexFinalMessages(db: RunnerDatabase, runID: string): string[] {
  return listAgentTurnsByRun(db, runID).filter(turn => turn.origin === "core_run" && turn.provider === "codex")
    .reverse().map(turn => turn.final_message);
}
