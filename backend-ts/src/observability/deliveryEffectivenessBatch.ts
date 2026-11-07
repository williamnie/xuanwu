import type { RunnerDatabase } from "../db/database.ts";
import { FACT_LIMIT, JSON_LIMIT, type WorkFactRows, FACT_EVENT_TYPES } from "./deliveryEffectivenessFacts.ts";

/** One bounded batch per source; window ranks preserve the former per-Work budgets and ordering. */
export function loadDeliveryFacts(db: RunnerDatabase, ids: number[]): Map<number, WorkFactRows> {
  const result = new Map<number, WorkFactRows>();
  for (const id of ids) result.set(id, { runs: [], events: [], approvals: [], notifications: [], recoveries: [], attempts: new Map() });
  for (let offset = 0; offset < ids.length; offset += 500) {
    const chunk = ids.slice(offset, offset + 500), marks = chunk.map(() => "?").join(",");
    if (!chunk.length) continue;
    const query = <T>(table: string, columns: string, partition: string, order: string, extra = "", args: Array<string | number> = []) =>
      db.sqlite.query<T & { issue_id: number }, Array<string | number>>(`select * from (
        select issue_id,${columns},row_number() over(partition by ${partition} order by ${order}) as _rank
        from ${table} where issue_id in (${marks}) ${extra}
      ) where _rank<=${FACT_LIMIT + 1} order by issue_id,_rank`).all(...chunk, ...args);
    for (const row of query<WorkFactRows["runs"][number]>("issue_runs", "id,run_id,started_at,ended_at", "issue_id", "attempt desc")) result.get(row.issue_id)!.runs.push(row);
    for (const row of query<WorkFactRows["events"][number]>("issue_events", `id,type,case when length(cast(payload as blob))<=${JSON_LIMIT} then payload else null end as payload`,
      "issue_id,type", "id desc", `and type in (${FACT_EVENT_TYPES.map(() => "?").join(",")})`, FACT_EVENT_TYPES)) result.get(row.issue_id)!.events.push(row);
    for (const row of query<WorkFactRows["approvals"][number]>("pi_approval_requests", "approval_id,created_at,resolved_at", "issue_id", "status,created_at desc,rowid")) result.get(row.issue_id)!.approvals.push(row);
    for (const row of query<WorkFactRows["notifications"][number]>("pi_notification_intents", "id,requires_user", "issue_id", "kind,state,created_at desc,rowid")) result.get(row.issue_id)!.notifications.push(row);
    for (const row of query<WorkFactRows["recoveries"][number]>("pi_recovery_attempts", "id,status", "issue_id", "created_at,action_type,status,rowid")) result.get(row.issue_id)!.recoveries.push(row);
    const runs = chunk.flatMap((id) => result.get(id)!.runs.slice(0, FACT_LIMIT)
      .map((run, order) => ({ run_id: run.run_id, issue_id: id, run_order: order })));
    if (runs.length) {
      // Rank cheap receipt keys first. Missing receipts consume one budget slot, as in workFacts.
      // Fetch JSON only for the first 65 effective slots per Work, not 65 receipts for every Run.
      const rows = db.sqlite.query<{ issue_id: number; run_id: string; id: string; cost_json: string | null }, [string]>(`
        with owners as (select json_extract(value,'$.run_id') run_id,json_extract(value,'$.issue_id') issue_id,
          json_extract(value,'$.run_order') run_order from json_each(?)),
        slots as materialized (
          select o.issue_id,o.run_id,a.attempt_id,
            row_number() over(partition by o.issue_id order by o.run_order,a.sequence) as slot
          from owners o left join run_attempts a on a.run_id=o.run_id
        ) select s.issue_id,s.run_id,a.attempt_id as id,
          case when length(cast(a.cost_json as blob))<=${JSON_LIMIT} then a.cost_json else null end as cost_json
        from slots s join run_attempts a on a.attempt_id=s.attempt_id
        where s.slot<=${FACT_LIMIT + 1} order by s.issue_id,s.slot
      `).all(JSON.stringify(runs));
      for (const row of rows) {
        const attempts = result.get(row.issue_id)!.attempts;
        if (!attempts.has(row.run_id)) attempts.set(row.run_id, []);
        attempts.get(row.run_id)!.push(row);
      }
    }
  }
  return result;
}

export function loadLatestDeliveryRuns(db: RunnerDatabase, ids: number[]) {
  const latest = new Map<number, WorkFactRows["runs"][number]>();
  for (let offset = 0; offset < ids.length; offset += 500) {
    const chunk = ids.slice(offset, offset + 500);
    for (const row of db.sqlite.query<WorkFactRows["runs"][number] & { issue_id: number }, number[]>(`select * from (
      select issue_id,id,run_id,started_at,ended_at,row_number() over(partition by issue_id order by attempt desc) as _rank
      from issue_runs where issue_id in (${chunk.map(() => "?").join(",")})
    ) where _rank=1`).all(...chunk)) latest.set(row.issue_id, row);
  }
  return latest;
}
