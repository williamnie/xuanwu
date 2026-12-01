import type { RunnerDatabase } from "../../db/database.ts";
import { cleanString } from "../../util/values.ts";
import { bt } from "../../i18n/text.ts";

// 生命周期决定在状态变更之后落盘。只采信本次状态变更对应的决定与终态 Run。
export function digestIssueReason(db: RunnerDatabase, issue: { id: number; status: string; error: string }): string {
  if (!["needs_user", "blocked", "failed"].includes(issue.status)) return issue.error;
  const evidence = db.sqlite.query<{ reason: string | null; provider_error: string | null }, [number, string]>(`
    with transition as (
      select id, issue_id, json_extract(payload,'$.status') as status from issue_events
      where issue_id=? and type='issue.status_changed' order by id desc limit 1
    )
    select (select json_extract(payload,'$.reason') from issue_events where issue_id=t.issue_id
      and type='issue.pi_lifecycle_decision.v1' and id>=t.id and json_extract(payload,'$.status')=t.status
      order by id desc limit 1) as reason,
      (select coalesce(nullif(json_extract(e.payload,'$.provider_reason'),''), r.error)
       from issue_events e join issue_runs r on r.id=json_extract(e.payload,'$.issue_run_id') and r.issue_id=t.issue_id
       where e.issue_id=t.issue_id and e.type='issue.pi_acceptance_requested.v1'
         and json_extract(e.payload,'$.provider_outcome')='failed' and e.id<t.id
         and r.attempt=(select max(attempt) from issue_runs where issue_id=t.issue_id)
         and not exists (select 1 from issue_events s where s.issue_id=t.issue_id
           and s.type='issue.status_changed' and s.id between e.id and t.id-1)
       order by e.id desc limit 1) as provider_error
    from transition t where t.status=?
  `).get(issue.id, issue.status);
  return [cleanString(evidence?.provider_error), cleanString(issue.error) || cleanString(evidence?.reason)]
    .filter((reason, index, reasons) => reason && reasons.indexOf(reason) === index).join(bt("b.pi.notifications.digestIssueEvidence.1"));
}
