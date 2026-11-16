import { RUN_PROGRESS_SOURCE_EVENT_LIMIT } from "./runProgressModel.ts";
import { createHash } from "node:crypto";
import type { NormalizedRunEvent } from "../../providers/types.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { projectRunAttemptProgress } from "../../events/runProgressProjector.ts";

export type AttemptProgress = ReturnType<typeof projectRunAttemptProgress> & { source_event_truncated?: boolean };
export type TelemetryEvent = {
  id: number;
  issue_id: number;
  type: string;
  created_at: string;
  payload: string;
};
export type TurnTelemetry = {
  version: 1;
  attempt_id: string;
  sequence: number;
  turn_id: string;
  session_id: string;
  progress: AttemptProgress;
  fact_keys: string[];
  commands: Array<{ occurred_at: string; command: string; exit_code: number | null }>;
  files: Array<{ occurred_at: string; count: number }>;
  recent: TelemetryEvent[];
};

export function mergeAttemptProgress(left: AttemptProgress, right: AttemptProgress): AttemptProgress {
  const phases = structuredClone(left.phase_summary);
  for (const phase of right.phase_summary) {
    const previous = phases.find(item => item.phase === phase.phase);
    if (!previous) phases.push(phase);
    else Object.assign(previous, {
      event_count: previous.event_count + phase.event_count,
      last_event_id: phase.last_event_id,
      last_occurred_at: phase.last_occurred_at
    });
  }
  const timeline = structuredClone(left.timeline);
  for (const item of right.timeline) {
    const previous = timeline.at(-1);
    if (previous?.phase !== item.phase) timeline.push(item);
    else Object.assign(previous, item, {
      first_event_id: previous.first_event_id,
      first_occurred_at: previous.first_occurred_at,
      event_count: previous.event_count + item.event_count
    });
  }
  return {
    ...right,
    latest: right.latest ?? left.latest,
    phase_summary: phases,
    timeline: timeline.slice(-RUN_PROGRESS_SOURCE_EVENT_LIMIT),
    timeline_truncated: left.timeline_truncated + right.timeline_truncated + Math.max(0, timeline.length - RUN_PROGRESS_SOURCE_EVENT_LIMIT),
    duplicate_event_count: left.duplicate_event_count + right.duplicate_event_count,
    ignored_event_count: left.ignored_event_count + right.ignored_event_count,
    source_event_count: left.source_event_count + right.source_event_count,
    source_event_truncated: Boolean(left.source_event_truncated || right.source_event_truncated),
    unique_event_count: left.unique_event_count + right.unique_event_count
  };
}

export function runFactKey(event: NormalizedRunEvent | undefined, occurredAt: string): string {
  return createHash("sha256").update(redactSensitiveText(JSON.stringify([event, occurredAt]))).digest("hex");
}
