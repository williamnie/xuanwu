import type { RunnerDatabase } from "../database.ts";
import { codexRecentEvents } from "./codexRunTelemetry.ts";
import type { TelemetryEvent } from "./runTelemetryModel.ts";

/** Keep historical/Claude logs, but never select process logs for opted-in Codex Runs. */
export const legacyObservationPredicate = `(e.type<>'issue.log' or not exists (
  select 1 from issue_events marker join issue_runs r on r.id=json_extract(marker.payload, '$.issue_run_id')
  where marker.type='run.telemetry_started.v1' and json_valid(marker.payload)
    and r.issue_id=e.issue_id and r.provider='codex'
    and (json_extract(case when json_valid(e.payload) then e.payload else '{}' end, '$.runtime_evidence_correlation.issue_run_id')=r.id
      or (json_extract(case when json_valid(e.payload) then e.payload else '{}' end, '$.runtime_evidence_correlation.issue_run_id') is null
        and julianday(e.created_at)>=julianday(r.started_at)
        and (r.ended_at='' or julianday(e.created_at)<=julianday(r.ended_at))))
))`;

export function issueObservationEvents(db: RunnerDatabase, issueID: number, limit: number): TelemetryEvent[] {
  const legacy = db.sqlite.query<TelemetryEvent, [number, number]>(`select e.id, e.issue_id, e.type, e.payload, e.created_at
    from issue_events e where e.issue_id=?
      and e.type not in ('run.telemetry_started.v1', 'run.provider_fact.v1')
      and ${legacyObservationPredicate}
    order by e.created_at desc, e.id desc limit ?`).all(issueID, limit);
  const runs = db.sqlite.query<{ id: string }, [number]>(`select distinct r.id from issue_runs r
    join issue_events marker on marker.issue_id=r.issue_id and marker.type='run.telemetry_started.v1'
      and json_valid(marker.payload) and json_extract(marker.payload, '$.issue_run_id')=r.id
    where r.issue_id=? and r.provider='codex'`).all(issueID);
  return [...legacy, ...runs.flatMap(run => codexRecentEvents(db, run.id))]
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id).slice(0, limit);
}

export function projectObservationEvents(db: RunnerDatabase, projectID: string, limit: number): TelemetryEvent[] {
  const legacy = db.sqlite.query<TelemetryEvent, [string]>(`select e.id, e.issue_id, e.type, e.payload, e.created_at
    from issue_events e join issues i on i.id=e.issue_id
    where i.project_id=? and e.type in ('issue.log', 'issue.error', 'runner.hold')
      and ${legacyObservationPredicate}
    order by e.created_at desc, e.id desc limit ${limit}`).all(projectID);
  const runs = db.sqlite.query<{ id: string }, [string]>(`select distinct r.id from issue_runs r
    join issues i on i.id=r.issue_id
    join issue_events marker on marker.issue_id=r.issue_id and marker.type='run.telemetry_started.v1'
      and json_valid(marker.payload) and json_extract(marker.payload, '$.issue_run_id')=r.id
    where i.project_id=? and r.provider='codex'`).all(projectID);
  return [...legacy, ...runs.flatMap(run => codexRecentEvents(db, run.id))]
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id).slice(0, limit);
}
