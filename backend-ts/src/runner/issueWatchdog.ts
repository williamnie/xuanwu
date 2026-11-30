import type { ExecutorProvider, ExecutorProviderId } from "../providers/types.ts";
import type { EventBus } from "../events/bus.ts";
import type { RunnerDatabase } from "../db/database.ts";
import { type ProjectLoopDecision, projectLoopDecision } from "./projectLoop.ts";
import { cleanString } from "../util/values.ts";
import { providerRuntimeBlocker, activeCapacityBlockers, activeProjectBlockers, recordWatchdogEvent, lastWatchdogKickAt, watchdogKickAttempts, publishNeedsUser, resolveChangedWatchdogAlerts, ensureWatchdogAttention, resolveInactiveWatchdogAlerts, resolveInactiveRuntimeMismatchAlerts, handleTerminalSessionMismatches } from "./issueWatchdogAlerts.ts";
import { startProjectLoop, projectLoopMaxParallelProjects } from "./projectLoopManager.ts";
import { readIssueDependency } from "../domain/work/issueDependency.ts";
import { getProject } from "../db/repositories/projects.ts";
import { executionLocationMaximum, projectExecutionLocation } from "../nodes/capacity.ts";
import { countActiveExecutorWorkAt, hasActiveExecutorWorkForProject } from "../db/repositories/issueQueue.ts";

export type IssueWatchdogSummary = {
  attentioned: number;
  candidates: number;
  escalated: number;
  kicked: number;
  recentlyKicked: number;
  scanned: number;
  skippedBusy: number;
  waiting: number;
};

export type IssueWatchdogInput = {
  bus?: Pick<EventBus, "publish">;
  database: RunnerDatabase;
  escalateAfterMs?: number;
  limit?: number;
  maxKickAttempts?: number;
  now?: Date | string;
  providers?: Partial<Record<ExecutorProviderId, ExecutorProvider>>;
  staleAfterMs?: number;
};

export type StaleTodoRow = {
  created_at: string;
  id: number;
  project_id: string;
  project_name: string;
  provider: string;
  status: string;
  title: string;
  updated_at: string;
};

export type WatchdogState = {
  attention: boolean;
  authority: string;
  nextCheckAt: string;
  reason: string;
  rootBlocker: unknown;
  stateKey: string;
};

export type StoredWatchdogState = { stateKey: string };

export const DEFAULT_ESCALATE_AFTER_MS = 2 * 60 * 1000;

export const DEFAULT_LIMIT = 20;

export const DEFAULT_MAX_KICK_ATTEMPTS = 3;

export const DEFAULT_STALE_AFTER_MS = 10 * 60 * 1000;

export const WATCHDOG_ALERT_PREFIX = "issue_watchdog_";

export const RUNTIME_MISMATCH_ALERT_PREFIX = "issue_runtime_mismatch_";

export function hash(value: string): string {
  let output = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    output ^= value.charCodeAt(index);
    output = Math.imul(output, 16777619);
  }
  return (output >>> 0).toString(36);
}

export function nextCheck(now: Date, delayMs: number): string {
  return new Date(now.getTime() + delayMs).toISOString();
}

export function cutoffISO(now: Date, staleAfterMs: number): string {
  return new Date(now.getTime() - staleAfterMs).toISOString();
}

export function optionalDate(value: Date | string | undefined): Date | undefined {
  if (value instanceof Date) return value;
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

export function positiveInteger(value: number | undefined, fallback: number): number {
  return Number.isInteger(value) && value !== undefined && value > 0 ? value : fallback;
}

export function boundedLimit(value: number): number {
  return Math.min(Math.max(Number.isFinite(value) ? Math.round(value) : DEFAULT_LIMIT, 1), DEFAULT_LIMIT);
}

export function listStaleTodoWithoutRuntime(
  db: RunnerDatabase,
  cutoff: string,
  now: string,
  limit: number
): StaleTodoRow[] {
  return db.sqlite.query<StaleTodoRow, [string, string, number]>(`
    select i.id, i.project_id, i.title, i.status, i.created_at, i.updated_at,
           p.name as project_name, p.provider
    from issues i
    join projects p on p.id=i.project_id
    where p.auto_run=1
      and i.status='todo'
      and (
        coalesce(nullif(i.updated_at, ''), i.created_at) <= ?
        or (
          i.auto_retry_reason like 'provider_infra_transient:%'
          and i.auto_retry_next_at<>''
          and i.auto_retry_next_at<=?
        )
      )
      and not exists (
        select 1 from issue_runs ir where ir.issue_id=i.id and ir.ended_at=''
      )
      and not exists (
        select 1 from agent_sessions s
        where s.issue_id=i.id
          and lower(replace(replace(replace(s.status, '_', ''), '-', ''), ' ', ''))
            in ('active', 'busy', 'inprogress', 'running')
      )
    order by i.updated_at asc, i.created_at asc, i.id asc
    limit ?
  `).all(cutoff, now, limit);
}

export function uniqueProjectRows(rows: StaleTodoRow[]): StaleTodoRow[] {
  return [...new Map(rows.map((row) => [row.project_id, row])).values()];
}

export function rowFromDecision(candidate: StaleTodoRow, decision: ProjectLoopDecision): StaleTodoRow {
  const issue = decision.issue;
  if (!issue) return candidate;
  return {
    ...candidate,
    created_at: issue.created_at,
    id: issue.id,
    project_id: issue.project_id,
    provider: decision.provider || candidate.provider,
    status: issue.status,
    title: issue.title,
    updated_at: issue.updated_at
  };
}

export function parsePayload(value: unknown): Record<string, unknown> {
  try {
    const parsed = JSON.parse(typeof value === "string" ? value : "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

export function statePayload(state: WatchdogState, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    authority: state.authority,
    next_check_at: state.nextCheckAt,
    not_runnable_reason: state.reason === "ready" ? "" : state.reason,
    root_blocker: state.rootBlocker,
    state_key: state.stateKey,
    ...extra
  };
}

export function latestWatchdogState(db: RunnerDatabase, issueID: number): StoredWatchdogState {
  const row = db.sqlite.query<{ payload: string }, [number]>(`
    select payload from issue_events
    where issue_id=? and type in ('issue.watchdog_kicked', 'issue.watchdog_needs_user', 'issue.watchdog_waiting')
    order by id desc limit 1
  `).get(issueID);
  return { stateKey: cleanString(parsePayload(row?.payload).state_key) };
}

export function handleRunnable(
  input: IssueWatchdogInput,
  row: StaleTodoRow,
  summary: IssueWatchdogSummary,
  now: Date,
  escalateAfterMs: number
): void {
  const state = waitState(row, {
    attention: false,
    authority: "work_relations(kind=depends_on)+issues.status",
    nextCheckAt: nextCheck(now, escalateAfterMs),
    reason: "ready",
    rootBlocker: null
  });
  const previous = latestWatchdogState(input.database, row.id);
  if (previous.stateKey !== state.stateKey) {
    resolveChangedWatchdogAlerts(input.database, row, state.stateKey, now);
    recordWatchdogEvent(input.database, row.id, "issue.watchdog_kicked", statePayload(state, {
      reason: "todo_without_session"
    }), now);
    startProjectLoop({
      bus: input.bus,
      database: input.database,
      providers: input.providers
    }, row.project_id);
    summary.kicked += 1;
    return;
  }

  const lastKick = lastWatchdogKickAt(input.database, row.id);
  if (lastKick && now.getTime() - Date.parse(lastKick) < escalateAfterMs) {
    summary.recentlyKicked += 1;
    return;
  }

  const kickAttempts = watchdogKickAttempts(input.database, row.id, state.stateKey);
  if (kickAttempts < positiveInteger(input.maxKickAttempts, DEFAULT_MAX_KICK_ATTEMPTS)) {
    recordWatchdogEvent(input.database, row.id, "issue.watchdog_kicked", statePayload(state, {
      attempt: kickAttempts + 1,
      reason: "todo_without_session"
    }), now);
    startProjectLoop({
      bus: input.bus,
      database: input.database,
      providers: input.providers
    }, row.project_id);
    summary.kicked += 1;
    return;
  }

  const stuck = { ...state, attention: true, reason: "runnable_without_runtime" };
  if (ensureWatchdogAttention(input.database, row, stuck, now)) summary.attentioned += 1;
  if (publishNeedsUser(input, row, now, "todo_without_session", stuck.stateKey)) {
    recordWatchdogEvent(input.database, row.id, "issue.watchdog_needs_user", statePayload(stuck, {
      diagnosis: "todo_without_session"
    }), now);
    summary.escalated += 1;
  }
}

export function handleWaiting(
  input: IssueWatchdogInput,
  row: StaleTodoRow,
  summary: IssueWatchdogSummary,
  now: Date,
  state: WatchdogState
): void {
  const previous = latestWatchdogState(input.database, row.id);
  if (previous.stateKey !== state.stateKey) {
    resolveChangedWatchdogAlerts(input.database, row, "", now);
    recordWatchdogEvent(input.database, row.id, "issue.watchdog_waiting", statePayload(state), now);
  }
  if (state.attention && ensureWatchdogAttention(input.database, row, state, now)) summary.attentioned += 1;
  summary.waiting += 1;
}

export function stateFromDecision(
  db: RunnerDatabase,
  row: StaleTodoRow,
  decision: ProjectLoopDecision,
  now: Date,
  staleAfterMs: number
): WatchdogState {
  if (decision.reason === "dependency_blocker") {
    const dependency = readIssueDependency(db, row.id);
    const reason = dependency?.reason ?? decision.reason;
    return waitState(row, {
      attention: ["dependency_cycle", "failed_dependency", "missing_dependency"].includes(reason),
      authority: decision.authority,
      nextCheckAt: nextCheck(now, staleAfterMs),
      reason,
      rootBlocker: dependency?.root_blockers ?? []
    });
  }
  if (decision.reason === "project_hold") {
    const hold = getProject(db, row.project_id)?.hold;
    return waitState(row, {
      attention: false,
      authority: decision.authority,
      nextCheckAt: hold?.next_check_at || nextCheck(now, staleAfterMs),
      reason: "project_hold",
      rootBlocker: hold ? {
        message: hold.message,
        project_id: row.project_id,
        reason: hold.reason
      } : { project_id: row.project_id }
    });
  }
  if (decision.reason === "provider_runtime") {
    const blocker = providerRuntimeBlocker(db, decision.provider);
    return waitState(row, {
      attention: true,
      authority: decision.authority,
      nextCheckAt: cleanString(blocker.next_check_at) || nextCheck(now, staleAfterMs),
      reason: blocker.issue_id ? "provider_backoff" : "provider_unavailable",
      rootBlocker: blocker
    });
  }
  return waitState(row, {
    attention: false,
    authority: decision.authority,
    nextCheckAt: nextCheck(now, staleAfterMs),
    reason: decision.reason,
    rootBlocker: { scope: decision.scope }
  });
}

export function waitState(
  row: StaleTodoRow,
  input: Omit<WatchdogState, "stateKey">
): WatchdogState {
  const identity = JSON.stringify({
    authority: input.authority,
    issue_id: row.id,
    issue_updated_at: row.updated_at,
    provider: row.provider,
    reason: input.reason,
    root_blocker: input.rootBlocker
  });
  return { ...input, stateKey: `issue-watchdog:${row.id}:${hash(identity)}` };
}

export async function runAutoRunIssueWatchdogOnce(input: IssueWatchdogInput): Promise<IssueWatchdogSummary> {
  const now = optionalDate(input.now) ?? new Date();
  const staleAfterMs = positiveInteger(input.staleAfterMs, DEFAULT_STALE_AFTER_MS);
  const escalateAfterMs = positiveInteger(input.escalateAfterMs, DEFAULT_ESCALATE_AFTER_MS);
  const cutoff = cutoffISO(now, staleAfterMs);
  const rows = uniqueProjectRows(listStaleTodoWithoutRuntime(
    input.database,
    cutoff,
    now.toISOString(),
    positiveInteger(input.limit, DEFAULT_LIMIT)
  ));
  resolveInactiveWatchdogAlerts(input.database, cutoff, now);
  resolveInactiveRuntimeMismatchAlerts(input.database, now);
  const summary: IssueWatchdogSummary = {
    attentioned: 0,
    candidates: rows.length,
    escalated: 0,
    kicked: 0,
    recentlyKicked: 0,
    scanned: rows.length,
    skippedBusy: 0,
    waiting: 0
  };
  handleTerminalSessionMismatches(input, summary, now, cutoff);
  if (rows.length === 0) return summary;

  // 名额按执行位置计算：中心本机满载不影响远程节点上的项目，反之亦然。
  const fullLocations = new Map<string, boolean>();
  const locationFull = (projectID: string) => {
    const location = projectExecutionLocation(input.database, projectID);
    if (!fullLocations.has(location)) {
      fullLocations.set(location, countActiveExecutorWorkAt(input.database, location) >=
        executionLocationMaximum(input.database, location, projectLoopMaxParallelProjects()));
    }
    return fullLocations.get(location)!;
  };
  let capacityBlocker: ReturnType<typeof activeCapacityBlockers> | undefined;

  for (const candidate of rows) {
    if (locationFull(candidate.project_id)) {
      capacityBlocker ??= activeCapacityBlockers(input.database);
      handleWaiting(input, candidate, summary, now, waitState(candidate, {
        attention: false,
        authority: "issues.status+issue_runs",
        nextCheckAt: nextCheck(now, escalateAfterMs),
        reason: "capacity_wait",
        rootBlocker: capacityBlocker
      }));
      summary.skippedBusy += 1;
      continue;
    }
    if (hasActiveExecutorWorkForProject(input.database, candidate.project_id, now)) {
      handleWaiting(input, candidate, summary, now, waitState(candidate, {
        attention: false,
        authority: "issues.status+issue_runs+project_execution_lock",
        nextCheckAt: nextCheck(now, escalateAfterMs),
        reason: "project_serial_wait",
        rootBlocker: activeProjectBlockers(input.database, candidate.project_id)
      }));
      summary.skippedBusy += 1;
      continue;
    }
    const decision = projectLoopDecision({
      bus: input.bus,
      database: input.database,
      now,
      projectId: candidate.project_id,
      providers: input.providers ?? {}
    }, false);
    const row = decision.issue ? rowFromDecision(candidate, decision) : candidate;
    if (!decision.allowed) {
      handleWaiting(input, row, summary, now, stateFromDecision(input.database, row, decision, now, staleAfterMs));
      continue;
    }
    handleRunnable(input, row, summary, now, escalateAfterMs);
    if (summary.kicked > 0) break;
  }
  return summary;
}
