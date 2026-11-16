import { readCodexTelemetry } from "../db/repositories/codexRunTelemetry.ts";
import type { RunnerDatabase } from "../db/database.ts";
import { recordIssueEvent } from "../db/repositories/issueEvents.ts";

/**
 * Busy-but-stuck detection for runs the Supervisor never looks at.
 *
 * The Issue Supervisor only examines runs whose session stopped or went
 * quiet. A run that keeps calling tools while repeating the same failing
 * command, or churns through commands without changing any file, stays
 * "fresh" and is never examined until it ends or exhausts its budget.
 *
 * This watch derives deterministic signals from the run's own command and
 * file-change telemetry and records them as `run.active_no_progress_observed.v1`.
 * It is observe-only: it never interrupts, steers or retries. The recorded
 * observations are the replay data used to decide whether a later phase may
 * hand them to the Supervisor's decision path.
 */
export const ACTIVE_NO_PROGRESS_EVENT = "run.active_no_progress_observed.v1";

export type ActiveRunWatchOptions = {
  /** Runs younger than this are left alone. */
  minRunAgeMs?: number;
  now?: Date;
  /** Same failing command (same exit code) at least this often in the window. */
  repeatedFailureThreshold?: number;
  /** Many commands and no file change in the window. */
  churnCommandThreshold?: number;
  windowMs?: number;
};

export type ActiveNoProgressSignal = {
  command_count: number;
  failed_command_count: number;
  file_change_count: number;
  reason: "repeating_failed_command" | "command_churn_without_changes";
  repeated_command?: string;
  repeated_exit_code?: number;
  repeated_count?: number;
  run_id: string;
  window_minutes: number;
};

const DEFAULTS = {
  churnCommandThreshold: 40,
  minRunAgeMs: 20 * 60_000,
  repeatedFailureThreshold: 4,
  windowMs: 20 * 60_000
};

export function observeActiveRunsWithoutProgress(db: RunnerDatabase, options: ActiveRunWatchOptions = {}): ActiveNoProgressSignal[] {
  const now = options.now ?? new Date();
  const config = { ...DEFAULTS, ...stripUndefined(options) };
  const startedBefore = storedTimestamp(new Date(now.getTime() - config.minRunAgeMs));
  const windowStart = storedTimestamp(new Date(now.getTime() - config.windowMs));
  const runs = db.sqlite.query<{ id: string; issue_id: number; started_at: string }, [string]>(
    `select r.id, r.issue_id, r.started_at from issue_runs r join issues i on i.id=r.issue_id
      where r.ended_at='' and i.status='in_progress' and r.started_at<>'' and r.started_at<=?
      order by r.started_at limit 200`
  ).all(startedBefore);
  const observed: ActiveNoProgressSignal[] = [];
  for (const run of runs) {
    const since = run.started_at > windowStart ? run.started_at : windowStart;
    const signal = runSignal(db, run.issue_id, run.id, since, config);
    if (!signal) continue;
    if (alreadyObserved(db, run.issue_id, run.id, signal.reason)) continue;
    recordIssueEvent(db, run.issue_id, ACTIVE_NO_PROGRESS_EVENT, { ...signal, mode: "observe_only", observed_at: now.toISOString() });
    observed.push(signal);
  }
  return observed;
}

function runSignal(
  db: RunnerDatabase,
  issueID: number,
  runID: string,
  since: string,
  config: typeof DEFAULTS
): ActiveNoProgressSignal | null {
  const telemetry = readCodexTelemetry(db, runID);
  const commands = telemetry ? telemetry.flatMap(turn => turn.commands)
    .filter(command => Date.parse(command.occurred_at) >= Date.parse(since))
    .sort((a, b) => a.occurred_at.localeCompare(b.occurred_at)) : db.sqlite.query<{ command: string; exit_code: number | null }, [number, string]>(
    `select coalesce(json_extract(payload, '$.command'), '') as command,
            json_extract(payload, '$.payload.exit_code') as exit_code
       from issue_events
      where issue_id=? and type='issue.log' and created_at>=? and json_valid(payload)
        and json_extract(payload, '$.payload.representation')='terminal_tool_observation'`
  ).all(issueID, since);
  const fileChanges = telemetry ? telemetry.flatMap(turn => turn.files)
    .filter(file => Date.parse(file.occurred_at) >= Date.parse(since)).reduce((count, file) => count + file.count, 0) : db.sqlite.query<{ count: number }, [number, string]>(
    `select count(*) as count from issue_events
      where issue_id=? and type='issue.log' and created_at>=? and json_valid(payload) and (
        json_extract(payload, '$.raw_method') in ('item/fileChange/outputDelta', 'turn/diff/updated') or
        json_extract(payload, '$.payload.item_type')='fileChange' or
        coalesce(json_extract(payload, '$.path'), '')<>'')`
  ).get(issueID, since)?.count ?? 0;
  const failed = commands.filter((item) => typeof item.exit_code === "number" && item.exit_code !== 0);
  const windowMinutes = Math.round(config.windowMs / 60_000);
  const base = {
    command_count: commands.length,
    failed_command_count: failed.length,
    file_change_count: fileChanges,
    run_id: runID,
    window_minutes: windowMinutes
  };
  const repeated = mostRepeated(failed);
  if (repeated && repeated.count >= config.repeatedFailureThreshold && !succeededAfter(commands, repeated.command)) {
    return {
      ...base,
      reason: "repeating_failed_command",
      repeated_command: repeated.command.slice(0, 500),
      repeated_count: repeated.count,
      repeated_exit_code: repeated.exitCode
    };
  }
  if (commands.length >= config.churnCommandThreshold && fileChanges === 0) {
    return { ...base, reason: "command_churn_without_changes" };
  }
  return null;
}

function mostRepeated(failed: Array<{ command: string; exit_code: number | null }>) {
  const counts = new Map<string, { command: string; count: number; exitCode: number }>();
  for (const item of failed) {
    const command = normalizeCommand(item.command);
    if (command === "") continue;
    const key = `${item.exit_code}\u0000${command}`;
    const entry = counts.get(key) ?? { command, count: 0, exitCode: Number(item.exit_code) };
    entry.count += 1;
    counts.set(key, entry);
  }
  return [...counts.values()].sort((left, right) => right.count - left.count)[0];
}

/** A later success of the same command means the loop was resolved. */
function succeededAfter(commands: Array<{ command: string; exit_code: number | null }>, command: string): boolean {
  let lastFailure = -1;
  commands.forEach((item, index) => {
    if (normalizeCommand(item.command) === command && item.exit_code !== 0) lastFailure = index;
  });
  return commands.slice(lastFailure + 1).some((item) => normalizeCommand(item.command) === command && item.exit_code === 0);
}

function normalizeCommand(command: string): string {
  return command.replace(/\s+/g, " ").trim();
}

function alreadyObserved(db: RunnerDatabase, issueID: number, runID: string, reason: string): boolean {
  return db.sqlite.query<{ id: number }, [number, string, string, string]>(
    `select id from issue_events where issue_id=? and type=? and json_valid(payload)
       and json_extract(payload, '$.run_id')=? and json_extract(payload, '$.reason')=? limit 1`
  ).get(issueID, ACTIVE_NO_PROGRESS_EVENT, runID, reason) !== null;
}

/** Issue rows store second-precision UTC timestamps; compare in the same form. */
function storedTimestamp(value: Date): string {
  return value.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function stripUndefined<T extends Record<string, unknown>>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as Partial<T>;
}
