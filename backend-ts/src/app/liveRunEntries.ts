import type { RunnerDatabase } from "../db/database.ts";
import type { ProviderEvent } from "../providers/types.ts";
import type { AppRunEntry } from "./appContract.ts";
import { issueLogPayload } from "../db/repositories/issueEventsArtifactWrite.ts";
import { projectRunLog, mergeRunEntries } from "./runTimeline.ts";

type TurnEntries = { attempt: number; entries: AppRunEntry[] };
const live = new WeakMap<RunnerDatabase, Map<string, Map<string, TurnEntries>>>();
const ENTRY_LIMIT = 2000;
let nextEntryID = 0;

/** Store the same bounded display projection as issue.log, without retaining provider bodies. */
export function observeLiveRunEntries(db: RunnerDatabase, runID: string, attempt: number, event: ProviderEvent): void {
  if (event.provider !== "codex" || !event.session?.sessionId || !event.session.turnId) return;
  const entries = projectRunLog(--nextEntryID, new Date().toISOString(), issueLogPayload(event));
  if (!entries.length) return;
  let runs = live.get(db);
  if (!runs) { runs = new Map(); live.set(db, runs); }
  let turns = runs.get(runID);
  if (!turns) { turns = new Map(); runs.set(runID, turns); }
  const id = `codex:${event.session.sessionId}:${event.session.turnId}`;
  const previous = turns.get(id);
  turns.set(id, { attempt, entries: mergeRunEntries([
    ...(previous?.attempt === attempt ? previous.entries : []), ...entries
  ]).slice(-ENTRY_LIMIT) });
}

export function readLiveRunEntries(db: RunnerDatabase, runID: string): AppRunEntry[] {
  const turns = live.get(db)?.get(runID);
  if (!turns) return [];
  // Replayed terminal items and process recovery must not resurrect completed entries.
  for (const row of db.sqlite.query<{ id: string }, [string]>(
    "select id from agent_turns where run_id=? and origin='core_run' and provider='codex' and status<>'running'"
  ).all(runID)) releaseLiveRunEntries(db, runID, row.id);
  return [...turns.values()].flatMap(turn => turn.entries);
}

export function releaseLiveRunEntries(db: RunnerDatabase, runID: string, turnID?: string): void {
  const runs = live.get(db);
  if (!turnID) { runs?.delete(runID); return; }
  const turns = runs?.get(runID);
  turns?.delete(turnID);
  if (!turns?.size) runs?.delete(runID);
}
