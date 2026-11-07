import type { RunnerDatabase } from "../../database.ts";
import { listEventSummaryProjectionForRead } from "../compactEventSummaryProjection.ts";
import type { EventSummaryProjection } from "../eventSummaryProjection.ts";
import type { PiActivityScope } from "./activityTimelineTypes.ts";
import type { listActivityIssueRuns } from "./activityTimelineReads.ts";
type Run = ReturnType<typeof listActivityIssueRuns>[number];
export function activityIssueChildren(db: RunnerDatabase, scope: PiActivityScope) {
  const events = new Map<number, EventSummaryProjection[]>(), runs = new Map<number, Run[]>();
  const ids = [...scope.issueIds];
  for (let offset = 0; offset < ids.length; offset += 500) {
    const chunk = ids.slice(offset, offset + 500);
    try {
      for (const event of listEventSummaryProjectionForRead(db, { issueIDs: chunk, limit: 500, since: scope.since, until: scope.until })) {
        if (!events.has(event.issue_id)) events.set(event.issue_id, []);
        events.get(event.issue_id)!.push(event);
      }
    } catch {
      // Preserve per-Issue fail-closed behavior for a corrupt projection without hiding healthy Issues.
      for (const issueID of chunk) {
        try { events.set(issueID, listEventSummaryProjectionForRead(db, { issueID, limit: 500, since: scope.since, until: scope.until })); }
        catch { events.set(issueID, []); }
      }
    }
    const time = "coalesce(nullif(ended_at,''),started_at)", args: Array<string | number> = [...chunk];
    const where = [`issue_id in (${chunk.map(() => "?").join(",")})`];
    for (const [date, operator] of [[scope.since, ">="], [scope.until, "<="]] as const) {
      if (date && Number.isFinite(Date.parse(date))) { where.push(`julianday(${time})${operator}julianday(?)`); args.push(date); }
    }
    for (const row of db.sqlite.query<Run & { issue_id: number }, Array<string | number>>(`select * from (
      select issue_id,id,provider,provider_session_id,started_at,ended_at,status,error,exit_reason,selection_reason,
        row_number() over(partition by issue_id order by ${time} desc,id desc) as _rank
      from issue_runs where ${where.join(" and ")}
    ) where _rank<=500 order by issue_id,_rank`).all(...args)) {
      if (!runs.has(row.issue_id)) runs.set(row.issue_id, []);
      runs.get(row.issue_id)!.push(row);
    }
  }
  return { events, runs };
}
