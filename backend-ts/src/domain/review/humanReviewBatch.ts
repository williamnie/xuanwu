import type { RunnerDatabase } from "../../db/database.ts";
import type { Issue } from "../../db/repositories/issues.ts";
import { mapIssueEventRow } from "../../db/repositories/issueEventsQueries.ts";
import type { IssueEvent } from "../../db/repositories/issueEvents.ts";
import { HUMAN_REVIEW_EVENT_TYPES, type IssueDecisionProjection } from "./humanReviewModel.ts";
import { humanReviewRequestsFromEvents, projectIssueDecision } from "./humanReviewProjection.ts";
import { PI_ACCEPTANCE_ACTIVITY_EVENT_TYPES, piAcceptanceActivityFromEvent } from "./piAcceptanceActivity.ts";

/** Same replay as the single-Issue reader, with independent 500-review/1-activity budgets per Issue. */
export function readIssueDecisionProjections(db: RunnerDatabase, issues: Issue[]): Map<number, IssueDecisionProjection> {
  const result = new Map<number, IssueDecisionProjection>();
  const human = Object.values(HUMAN_REVIEW_EVENT_TYPES), humanSet = new Set<string>(human);
  const types = [...human, ...Object.values(PI_ACCEPTANCE_ACTIVITY_EVENT_TYPES)];
  const family = `case when type in (${human.map((type) => `'${type}'`).join(",")}) then 1 else 0 end`;
  for (let offset = 0; offset < issues.length; offset += 500) {
    const batch = issues.slice(offset, offset + 500), events = new Map<number, IssueEvent[]>();
    const rows = db.sqlite.query<IssueEvent, number[]>(`select * from (
      select id,issue_id,type,payload,created_at,${family} as _family,
        row_number() over(partition by issue_id,${family} order by id desc) as _rank
      from issue_events where issue_id in (${batch.map(() => "?").join(",")})
        and type in (${types.map((type) => `'${type}'`).join(",")})
    ) where (_family=1 and _rank<=500) or (_family=0 and _rank<=1) order by issue_id,id asc`).all(...batch.map((issue) => issue.id));
    for (const row of rows) {
      const event = mapIssueEventRow(db, row, false);
      if (!events.has(event.issue_id)) events.set(event.issue_id, []);
      events.get(event.issue_id)!.push(event);
    }
    for (const issue of batch) {
      const source = events.get(issue.id) ?? [];
      const requests = humanReviewRequestsFromEvents(source.filter((event) => humanSet.has(event.type)));
      const activity = piAcceptanceActivityFromEvent(source.find((event) => !humanSet.has(event.type)));
      result.set(issue.id, projectIssueDecision(issue, requests, activity));
    }
  }
  return result;
}
