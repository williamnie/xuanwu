import type { RunnerDatabase } from "../database.ts";
import { projectRunAttemptProgress } from "../../events/runProgressProjector.ts";
import { readCodexFacts, readCodexTelemetry } from "./codexRunTelemetry.ts";
import { mergeAttemptProgress } from "./runTelemetryModel.ts";
import { attemptInitialPhase, parseProjectionEvents } from "./runProgressEvents.ts";
import { runFactKey, type AttemptProgress } from "./runTelemetryModel.ts";
import { RUN_PROGRESS_SOURCE_EVENT_LIMIT, type AttemptProjectionRow, type RunProjectionRow } from "./runProgressModel.ts";

export function codexAttemptProjections(db: RunnerDatabase, run: RunProjectionRow, attempts: AttemptProjectionRow[]): AttemptProgress[] | null {
  const turns = readCodexTelemetry(db, run.legacy_id);
  if (!turns) return null;
  const facts = parseProjectionEvents(readCodexFacts(db, run.legacy_id), attempts);
  return attempts.map(attempt => {
    const snapshots = turns.filter(turn => turn.attempt_id === attempt.attempt_id);
    const snapshot = snapshots.sort((a, b) =>
      (a.progress.latest?.occurred_at ?? "").localeCompare(b.progress.latest?.occurred_at ?? "") ||
      a.progress.source_event_count - b.progress.source_event_count).at(-1);
    const remaining = facts.events.filter(source => {
      if (source.attempt_id !== attempt.attempt_id) return false;
      return !snapshot?.fact_keys.includes(runFactKey(source.event, source.occurred_at));
    });
    const tail = projectRunAttemptProgress({ events: remaining, timelineLimit: RUN_PROGRESS_SOURCE_EVENT_LIMIT,
      initialPhase: snapshot?.progress.current_phase ?? attemptInitialPhase(run, attempt) });
    const projection = snapshot ? mergeAttemptProgress(snapshot.progress, tail) : tail;
    const initialPhase = attemptInitialPhase(run, attempt);
    if (!["succeeded", "failed", "cancelled", "interrupted"].includes(initialPhase)) return projection;
    // The legacy projector starts from the current Attempt status, including terminal
    // statuses. In that case only matching terminal facts contribute to its timeline.
    const terminal = projectRunAttemptProgress({
      events: facts.events.filter(source => source.attempt_id === attempt.attempt_id),
      initialPhase, timelineLimit: RUN_PROGRESS_SOURCE_EVENT_LIMIT
    });
    const accepted = terminal.timeline.reduce((count, item) => count + item.event_count, 0);
    return { ...projection, current_phase: terminal.current_phase, latest: terminal.latest,
      phase_summary: terminal.phase_summary, timeline: terminal.timeline,
      timeline_truncated: terminal.timeline_truncated,
      ignored_event_count: Math.max(0, projection.unique_event_count - accepted) };
  });
}
