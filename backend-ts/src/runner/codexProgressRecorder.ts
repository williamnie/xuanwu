import { isRunCostTelemetry } from "./issueLogPersistence.telemetry.ts";
import { issueTimestamp } from "../db/repositories/issueCreate.ts";
import type { RunnerDatabase } from "../db/database.ts";
import type { ProviderEvent } from "../providers/types.ts";
import { projectRunAttemptProgress, type RunProgressSourceEvent } from "../events/runProgressProjector.ts";
import { RUN_PROGRESS_SOURCE_EVENT_LIMIT, eventSummary } from "../db/repositories/runProgressModel.ts";
import { CODEX_FACT_EVENT, CODEX_TELEMETRY_EVENT, liveRunTelemetry, readCodexTelemetry, usesCodexTelemetry } from "../db/repositories/codexRunTelemetry.ts";
import { runFactKey, mergeAttemptProgress, type TurnTelemetry, type TelemetryEvent } from "../db/repositories/runTelemetryModel.ts";
import { objectValue } from "../util/values.ts";
import { redactSensitiveText } from "../util/redact.ts";
import { normalModeEvent } from "./issueLogPersistence.budget.ts";
import type { IssueLogMode } from "./issueLogPersistence.ts";

export type ProgressWrite = { type: string; payload: string; created_at: string };

export function createCodexProgressRecorder(
  db: RunnerDatabase | undefined, issueID: number, runID: string, sequence: number,
  mode: IssueLogMode, write: (task: ProgressWrite) => void
) {
  let enabled: boolean | undefined;
  let ordinal = 0;
  const events: RunProgressSourceEvent[] = [];
  let base: TurnTelemetry["progress"] | undefined;
  const states = new Map<string, TurnTelemetry>();
  const completedTurns = new Set<string>();
  const factKeys = new Set<string>();
  const attemptID = `xw:run:issue_runs:${runID}~attempt:${sequence}`;
  const now = issueTimestamp;
  const enable = (event: ProviderEvent): boolean => {
    if (!db || event.provider !== "codex") return false;
    if (enabled !== undefined) return enabled;
    // A reattached pre-migration Run keeps its original reader for its entire lifetime.
    const existing = usesCodexTelemetry(db, runID);
    const historicalTurn = !existing && db.sqlite.query(
      "select 1 from agent_turns where run_id=? and origin='core_run' limit 1"
    ).get(runID);
    const old = historicalTurn || (!existing && db.sqlite.query(`select 1 from issue_events e join issue_runs r on r.id=?
      where e.issue_id=? and e.type='issue.log' and json_valid(e.payload)
      and (json_extract(e.payload, '$.runtime_evidence_correlation.issue_run_id')=r.id
        or (json_extract(e.payload, '$.runtime_evidence_correlation.issue_run_id') is null
          and julianday(e.created_at)>=julianday(r.started_at)
          and (r.ended_at='' or julianday(e.created_at)<=julianday(r.ended_at)))) limit 1`).get(runID, issueID));
    enabled = !old;
    if (!enabled) return false;
    for (const row of db.sqlite.query<{ id: string }, [string]>(
      "select id from agent_turns where run_id=? and provider='codex' and origin='core_run' and status<>'running'"
    ).all(runID)) completedTurns.add(row.id);
    const previous = readCodexTelemetry(db, runID)?.filter(turn => turn.attempt_id === attemptID).at(-1);
    base = previous?.progress;
    for (const key of previous?.fact_keys ?? []) factKeys.add(key);
    liveRunTelemetry(db, runID);
    if (!existing) write({ type: CODEX_TELEMETRY_EVENT,
      payload: JSON.stringify({ issue_run_id: runID, provider: "codex", version: 1 }), created_at: now() });
    return true;
  };
  const compact = (event: ProviderEvent, at: string): TelemetryEvent => {
    const payload = {
      issue_run_id: runID, attempt_id: attemptID, provider: "codex",
      session_id: event.session?.sessionId ?? "", turn_id: event.session?.turnId ?? "",
      type: event.type, status: event.status ?? "", error: bounded(event.error),
      text: bounded(event.text), command: bounded(event.command), path: bounded(event.path),
      raw_method: event.raw?.method ?? event.runEvent?.source.method ?? "",
      run_event: event.runEvent, fact_key: runFactKey(event.runEvent, at)
    };
    return { id: ++ordinal, issue_id: issueID, type: CODEX_FACT_EVENT, created_at: at,
      payload: redactSensitiveText(JSON.stringify(payload)) };
  };
  const observe = (event: ProviderEvent) => {
    if (!enable(event) || !db) return;
    const sessionID = event.session?.sessionId ?? "";
    const turnID = event.session?.turnId ?? "";
    if (!sessionID || !turnID) return;
    const id = `codex:${sessionID}:${turnID}`;
    if (completedTurns.has(id)) return;
    const at = now();
    const row = compact(event, at);
    let state = states.get(id);
    if (!state) {
      state = { version: 1, attempt_id: attemptID, sequence, turn_id: turnID, session_id: sessionID,
        progress: projectRunAttemptProgress({ events: [], initialPhase: "running" }),
        commands: [], files: [], recent: [], fact_keys: [] };
      states.set(id, state);
    }
    state.recent.push(row);
    state.recent = state.recent.slice(-20);
    const payload = objectValue(event.payload);
    if (payload.representation === "terminal_tool_observation") state.commands.push({
      occurred_at: at, command: redactSensitiveText(event.command ?? ""),
      exit_code: typeof payload.exit_code === "number" ? payload.exit_code : null
    });
    if (["item/fileChange/outputDelta", "turn/diff/updated"].includes(event.raw?.method ?? "") ||
      payload.item_type === "fileChange" || event.path) {
      const previous = state.files.at(-1);
      if (previous?.occurred_at === at) previous.count++;
      else state.files.push({ occurred_at: at, count: 1 });
    }
    if (event.runEvent) {
      if (isFact(event.runEvent)) factKeys.add(runFactKey(event.runEvent, at));
      state.fact_keys = [...factKeys];
      events.push({ attempt_id: attemptID, attempt_sequence: sequence, event: event.runEvent,
        occurred_at: at, source_event_id: 0,
        summary: progressSummary(event) });
      if (events.length > RUN_PROGRESS_SOURCE_EVENT_LIMIT + 1) events.shift();
      const projection = projectRunAttemptProgress({ events: events.slice(-RUN_PROGRESS_SOURCE_EVENT_LIMIT), timelineLimit: RUN_PROGRESS_SOURCE_EVENT_LIMIT, initialPhase: base?.current_phase ?? "running" });
      const boundedProjection = { ...projection, source_event_truncated: events.length > RUN_PROGRESS_SOURCE_EVENT_LIMIT };
      state.progress = base ? mergeAttemptProgress(base, boundedProjection) : boundedProjection;
    }
    liveRunTelemetry(db, runID).set(id, state);
  };
  return {
    observe,
    fact(event: ProviderEvent) {
      if (!enable(event)) return;
      const normalized = event.runEvent;
      if (!isFact(normalized)) return;
      const row = compact(event, now());
      write({ type: CODEX_FACT_EVENT, payload: row.payload, created_at: row.created_at });
      // Normal mode previously filtered approvals. Facts must remain visible immediately.
      if (mode === "normal" && !normalModeEvent(event) && !isRunCostTelemetry(event)) observe(event);
    },
    snapshot(id: string): TurnTelemetry | undefined {
      const snapshot = states.get(id);
      return snapshot && !completedTurns.has(id) ? structuredClone(snapshot) : undefined;
    },
    complete(event: ProviderEvent) {
      if (!enabled || (event.raw?.method !== "turn/completed" && !event.runEvent?.terminal)) return;
      const id = `codex:${event.session?.sessionId}:${event.session?.turnId}`;
      const snapshot = states.get(id);
      if (snapshot && !completedTurns.has(id)) {
        completedTurns.add(id);
      }
    }
  };
}

function bounded(value: string | undefined): string {
  return redactSensitiveText(value ?? "").slice(0, 260);
}

function progressSummary(event: ProviderEvent): string {
  const summary = redactSensitiveText(eventSummary({ ...event, raw_method: event.raw?.method }, event.runEvent!))
    .trim().replace(/\s+/g, " ");
  return summary.length <= 240 ? summary : `${summary.slice(0, 237)}...`;
}

function isFact(event: ProviderEvent["runEvent"]): boolean {
  return Boolean(event && (event.terminal ||
    ["approval_requested", "approval_resolved", "error"].includes(event.kind)));
}
