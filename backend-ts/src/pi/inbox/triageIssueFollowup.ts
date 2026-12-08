import type { RunnerDatabase } from "../../db/database.ts";
import { recordIssueEvent } from "../../db/repositories/issueEvents.ts";
import { updateIssue } from "../../db/repositories/issueUpdate.ts";
import { bt } from "../../i18n/text.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { matterForEntity } from "../matters/matterStore.ts";
import type { TriageContextMessage } from "./triageContext.ts";

const EVENT_TYPE = "issue.inbox_followup.v1";

export function appendInboxIssueFollowup(db: RunnerDatabase, matterId: number, projectId: string,
  eventIds: number[], segment: TriageContextMessage[]): number | null {
  const issue = db.sqlite.query<{ id: number; description: string; status: string }, [number, string, string]>(`
    select i.id, i.description, i.status from matter_links l join issues i on cast(i.id as text) = l.entity_id
    where l.matter_id = ? and l.entity_type = 'issue' and i.status in ('triage','todo','in_progress')
      and (? = '' or i.project_id = ?)
    order by case i.status when 'todo' then 0 when 'triage' then 1 else 2 end, i.updated_at desc, i.id desc limit 1
  `).get(matterId, projectId, projectId);
  if (!issue) return null;
  const candidates = segment.filter((message) => eventIds.includes(message.event_id) && message.to_triage).filter((message) => {
    const owner = matterForEntity(db, "external_event", message.event_id);
    return owner === null || owner === matterId;
  });
  if (candidates.length !== eventIds.length) return null;
  const unrecorded = candidates.filter((message) => !db.sqlite.query(
    `select 1 from issue_events e, json_each(case when json_valid(e.payload) then e.payload else '{}' end, '$.event_ids') j
      where e.issue_id = ? and e.type = ? and j.value = ? limit 1`
  ).get(issue.id, EVENT_TYPE, message.event_id));
  if (!unrecorded.length) return issue.id;
  const body = unrecorded.map((message) => {
    const text = redactSensitiveText(message.text).replace(/\s+/g, " ").trim().slice(0, 700);
    return `> external_event:${message.event_id} — ${text}`;
  }).join("\n");
  if (issue.status !== "in_progress") {
    updateIssue(db, issue.id, { description: `${issue.description.trimEnd()}\n\n## ${bt("b.pi.inbox.triageIssueFollowup.heading")}\n\n${body}` });
  }
  recordIssueEvent(db, issue.id, EVENT_TYPE, { event_ids: unrecorded.map((message) => message.event_id), matter_id: matterId, body, during_execution: issue.status === "in_progress" });
  return issue.id;
}
