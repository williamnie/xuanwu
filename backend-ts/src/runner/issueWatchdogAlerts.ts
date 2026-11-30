import { WATCHDOG_ALERT_PREFIX, RUNTIME_MISMATCH_ALERT_PREFIX, type StaleTodoRow, type WatchdogState, parsePayload, type IssueWatchdogInput, DEFAULT_LIMIT, type IssueWatchdogSummary, positiveInteger, boundedLimit } from "./issueWatchdog.ts";
import { listPiGuardianAlerts, resolvePiGuardianAlert, upsertPiGuardianAlert } from "../db/repositories/pi.ts";
import type { RunnerDatabase } from "../db/database.ts";
import { cleanString } from "../util/values.ts";
import { getProject } from "../db/repositories/projects.ts";
import { publishPiNeedsUserNotification } from "../notifications/piNotifier.ts";

export function ensureWatchdogAttention(
  db: RunnerDatabase,
  row: StaleTodoRow,
  state: WatchdogState,
  now: Date
): boolean {
  const alertType = `${WATCHDOG_ALERT_PREFIX}${state.reason}`;
  const groupKey = attentionGroupKey(db, row.id, state.stateKey);
  const existing = listPiGuardianAlerts(db, { projectId: row.project_id, status: "open" })
    .some((alert) => alert.issue_id === row.id && alert.alert_type === alertType && alert.run_group_id === groupKey);
  if (existing) return false;
  upsertPiGuardianAlert(db, {
    alert_type: alertType,
    evidence_json: [`issue:${row.id}`, `watchdog_state:${state.stateKey}`],
    issue_id: row.id,
    message: watchdogAttentionMessage(row, state),
    project_id: row.project_id,
    run_group_id: groupKey,
    severity: "medium",
    watchdog_seen_at: now.toISOString()
  });
  return true;
}

export function attentionGroupKey(db: RunnerDatabase, issueID: number, stateKey: string): string {
  const row = db.sqlite.query<{ id: number }, [number, string]>(`
    select id from issue_events
    where issue_id=? and type in ('issue.watchdog_kicked', 'issue.watchdog_waiting')
      and json_valid(payload) and json_extract(payload, '$.state_key')=?
    order by id desc limit 1
  `).get(issueID, stateKey);
  return `${stateKey}:event:${row?.id ?? 0}`;
}

export function resolveChangedWatchdogAlerts(
  db: RunnerDatabase,
  row: StaleTodoRow,
  activeStateKey: string,
  now: Date
): void {
  for (const status of ["open", "acked"] as const) {
    for (const alert of listPiGuardianAlerts(db, { projectId: row.project_id, status })) {
      if (alert.issue_id !== row.id || !alert.alert_type.startsWith(WATCHDOG_ALERT_PREFIX) ||
        alert.run_group_id === activeStateKey) continue;
      resolvePiGuardianAlert(db, alert.id, {
        evidence_json: alert.evidence_json,
        message: `issue #${row.id} watchdog condition recovered`,
        watchdog_seen_at: now.toISOString()
      });
    }
  }
}

export function resolveInactiveWatchdogAlerts(db: RunnerDatabase, cutoff: string, now: Date): void {
  for (const status of ["open", "acked"] as const) {
    for (const alert of listPiGuardianAlerts(db, { status })) {
      if (!alert.alert_type.startsWith(WATCHDOG_ALERT_PREFIX) || alert.issue_id <= 0) continue;
      if (issueStillWatchdogCandidate(db, alert.issue_id, cutoff)) continue;
      resolvePiGuardianAlert(db, alert.id, {
        evidence_json: alert.evidence_json,
        message: `issue #${alert.issue_id} watchdog condition recovered`,
        watchdog_seen_at: now.toISOString()
      });
    }
  }
}

export function resolveInactiveRuntimeMismatchAlerts(db: RunnerDatabase, now: Date): void {
  for (const status of ["open", "acked"] as const) {
    for (const alert of listPiGuardianAlerts(db, { status })) {
      if (!alert.alert_type.startsWith(RUNTIME_MISMATCH_ALERT_PREFIX) || alert.issue_id <= 0) continue;
      if (runtimeMismatchStillActive(db, alert.issue_id)) continue;
      resolvePiGuardianAlert(db, alert.id, {
        evidence_json: alert.evidence_json,
        message: `issue #${alert.issue_id} runtime mismatch recovered`,
        watchdog_seen_at: now.toISOString()
      });
    }
  }
}

export function runtimeMismatchStillActive(db: RunnerDatabase, issueID: number): boolean {
  return db.sqlite.query<{ active: number }, [number]>(`
    select exists(
      select 1 from issues i
      join issue_runs ir on ir.issue_id=i.id and ir.ended_at=''
      join agent_sessions session on session.issue_id=i.id
        and session.provider_session_id=coalesce(nullif(ir.provider_session_id, ''), session.provider_session_id)
      where i.id=? and i.status='in_progress'
        and lower(replace(replace(replace(session.status, '_', ''), '-', ''), ' ', ''))
          in ('aborted','cancelled','completed','done','error','failed','stopped')
    ) as active
  `).get(issueID)?.active === 1;
}

export function issueStillWatchdogCandidate(db: RunnerDatabase, issueID: number, cutoff: string): boolean {
  return (db.sqlite.query<{ active: number }, [number, string]>(`
    select exists(
      select 1 from issues i join projects p on p.id=i.project_id
      where i.id=? and p.auto_run=1 and i.status='todo'
        and coalesce(nullif(i.updated_at, ''), i.created_at)<=?
        and not exists (select 1 from issue_runs ir where ir.issue_id=i.id and ir.ended_at='')
        and not exists (
          select 1 from agent_sessions s where s.issue_id=i.id
            and lower(replace(replace(replace(s.status, '_', ''), '-', ''), ' ', ''))
              in ('active', 'busy', 'inprogress', 'running')
        )
    ) as active
  `).get(issueID, cutoff)?.active ?? 0) === 1;
}

export function watchdogAttentionMessage(row: StaleTodoRow, state: WatchdogState): string {
  const next = state.nextCheckAt ? ` next_check_at=${state.nextCheckAt}` : "";
  return `issue #${row.id} watchdog wait: ${state.reason}; root_blocker=${JSON.stringify(state.rootBlocker)}.${next}`;
}

export function providerRuntimeBlocker(db: RunnerDatabase, provider: string): Record<string, unknown> {
  const row = db.sqlite.query<{
    event_id: number; issue_id: number; next_check_at: string; payload: string;
  }, [string]>(`
    select event.id as event_id, event.issue_id, i.auto_retry_next_at as next_check_at, event.payload
    from issue_events event
    join issues i on i.id=event.issue_id
    where event.type='issue.provider_deferred'
      and i.auto_retry_reason=?
    order by event.id desc limit 1
  `).get(`provider_infra_transient:${provider}`);
  if (!row) return { provider };
  return {
    event_id: row.event_id,
    issue_id: row.issue_id,
    next_check_at: row.next_check_at || cleanString(parsePayload(row.payload).next_check_at),
    provider
  };
}

export function activeCapacityBlockers(db: RunnerDatabase): Array<Record<string, unknown>> {
  return db.sqlite.query<{ id: number; project_id: string; status: string }, []>(`
    select distinct i.id, i.project_id, i.status
    from issues i left join issue_runs ir on ir.issue_id=i.id and ir.ended_at=''
    where (i.status='in_progress' or ir.id is not null)
      and not (ir.id is not null and exists (
        select 1 from issue_events event
        where event.issue_id=i.id and event.type='issue.provider_deferred'
          and event.created_at>=ir.started_at
      ))
    order by i.id limit 10
  `).all().map((row) => ({ issue_id: row.id, project_id: row.project_id, status: row.status }));
}

export function activeProjectBlockers(db: RunnerDatabase, projectID: string): Array<Record<string, unknown>> {
  const cwd = cleanString(getProject(db, projectID)?.cwd);
  return db.sqlite.query<{ id: number; project_id: string; status: string }, [string, string, string]>(`
    select distinct i.id, i.project_id, i.status
    from issues i
    join projects p on p.id=i.project_id
    left join issue_runs ir on ir.issue_id=i.id and ir.ended_at=''
    where (i.project_id=? or (?<>'' and trim(p.cwd)=?))
      and (i.status='in_progress' or ir.id is not null)
    order by i.id limit 10
  `).all(projectID, cwd, cwd).map((row) => ({
    issue_id: row.id,
    project_id: row.project_id,
    status: row.status
  }));
}

export function publishNeedsUser(
  input: IssueWatchdogInput,
  row: StaleTodoRow,
  now: Date,
  diagnosis: "todo_without_session",
  stateKey: string
): boolean {
  return publishPiNeedsUserNotification({
    actionID: `${stateKey}:${diagnosis}`,
    bus: input.bus,
    database: input.database,
    diagnosis,
    issue: { id: row.id, project_id: row.project_id, status: row.status, title: row.title },
    message: `issue #${row.id} 停在 todo，watchdog kick 后仍没有 open run 或 active session。`,
    nextStep: "请检查 runner loop/provider 状态；恢复后 retry 或重新触发项目执行。",
    now,
    project: { id: row.project_id, name: row.project_name },
    provider: row.provider
  }) !== null;
}

export function lastWatchdogKickAt(db: RunnerDatabase, issueID: number): string {
  return db.sqlite.query<{ created_at: string }, [number]>(`
    select created_at from issue_events
    where issue_id=? and type='issue.watchdog_kicked'
    order by created_at desc, id desc limit 1
  `).get(issueID)?.created_at ?? "";
}

export function watchdogKickAttempts(db: RunnerDatabase, issueID: number, stateKey: string): number {
  return db.sqlite.query<{ count: number }, [number, string]>(`
    select count(*) as count from issue_events
    where issue_id=? and type='issue.watchdog_kicked'
      and json_valid(payload) and json_extract(payload, '$.state_key')=?
  `).get(issueID, stateKey)?.count ?? 0;
}

export function recordWatchdogEvent(
  db: RunnerDatabase,
  issueID: number,
  type: "issue.watchdog_kicked" | "issue.watchdog_needs_user" |
    "issue.watchdog_runtime_mismatch" | "issue.watchdog_waiting",
  payload: Record<string, unknown>,
  now: Date
): void {
  db.sqlite.run(
    `insert into issue_events (issue_id, type, payload, created_at) values (?, ?, ?, ?)`,
    [issueID, type, JSON.stringify(payload), now.toISOString()]
  );
}

export function handleTerminalSessionMismatches(
  input: IssueWatchdogInput,
  summary: IssueWatchdogSummary,
  now: Date,
  cutoff: string
): void {
  const rows = terminalSessionMismatchRows(
    input.database,
    cutoff,
    positiveInteger(input.limit, DEFAULT_LIMIT)
  );
  summary.candidates += rows.length;
  summary.scanned += rows.length;
  for (const row of rows) {
    const stateKey = `runtime-mismatch:${row.id}:${row.updated_at}`;
    const alertType = `${RUNTIME_MISMATCH_ALERT_PREFIX}terminal_session_open_run`;
    const existing = listPiGuardianAlerts(input.database, { projectId: row.project_id, status: "open" })
      .some((alert) => alert.issue_id === row.id && alert.alert_type === alertType && alert.run_group_id === stateKey);
    if (!existing) {
      upsertPiGuardianAlert(input.database, {
        alert_type: alertType,
        evidence_json: [`issue:${row.id}`, "diagnosis:in_progress_session_ended"],
        issue_id: row.id,
        message: `issue #${row.id} 的 Provider Session 已结束，但 Issue/Run 仍为 in_progress。`,
        project_id: row.project_id,
        run_group_id: stateKey,
        severity: "high",
        watchdog_seen_at: now.toISOString()
      });
      recordWatchdogEvent(input.database, row.id, "issue.watchdog_runtime_mismatch", {
        diagnosis: "in_progress_session_ended",
        state_key: stateKey
      }, now);
      summary.attentioned += 1;
    }
    const notification = publishPiNeedsUserNotification({
      actionID: stateKey,
      bus: input.bus,
      database: input.database,
      diagnosis: "in_progress_session_ended",
      issue: {
        id: row.id,
        project_id: row.project_id,
        status: row.status,
        title: row.title
      },
      message: "Provider Session 已结束，但 Runner 没有完成状态对账，自动队列仍被占用。",
      nextStep: "PI 将继续尝试状态修复；若告警持续，请检查最近的 Supervisor 决策和恢复动作。",
      now,
      project: { id: row.project_id, name: row.project_name },
      provider: row.provider
    });
    if (notification) summary.escalated += 1;
  }
}

export function terminalSessionMismatchRows(
  db: RunnerDatabase,
  cutoff: string,
  limit: number
): StaleTodoRow[] {
  return db.sqlite.query<StaleTodoRow, [string]>(`
    select distinct i.id, i.project_id, p.name as project_name, i.title, i.status,
      coalesce(nullif(ir.provider, ''), p.provider) as provider,
      i.created_at, i.updated_at
    from issues i
    join projects p on p.id=i.project_id and p.auto_run=1
    join issue_runs ir on ir.issue_id=i.id and ir.ended_at=''
    join agent_sessions session on session.issue_id=i.id
      and session.provider=coalesce(nullif(ir.provider, ''), session.provider)
      and session.provider_session_id=coalesce(nullif(ir.provider_session_id, ''), session.provider_session_id)
    where i.status='in_progress'
      and lower(replace(replace(replace(session.status, '_', ''), '-', ''), ' ', ''))
        in ('aborted','cancelled','completed','done','error','failed','stopped')
      and session.updated_at<=?
    order by session.updated_at asc, i.id asc limit ${boundedLimit(limit)}
  `).all(cutoff);
}
