import type { RunnerDatabase } from "../../../db/database.ts";
import { upsertInboxTriageAnnotation } from "../../../db/repositories/inbox/inboxTriageAnnotations.ts";
import type { InboxTriageJob } from "../inboxScheduler.ts";
import type { SourceEventLine } from "../sourceEvent.ts";
import { TRIAGE_CONCLUSIONS, type SegmentLabel } from "./labelSheet.ts";
import { PREDICTION_PRIORITY, type ReplayConclusion, type ReplayProject } from "./replayMetrics.ts";

export type ReplayCorrectionLabel = SegmentLabel & { updated_at?: string };
type TimedLabel = { label: ReplayCorrectionLabel; availableAt: number };
type PreviousDecision = { id: number; triage_run_id: number; conclusion: ReplayConclusion; event_ids_json: string };

/** 标注只能在同一会话的后续段使用。离线标注表没有标注时间时，以最后一条被标消息的时间为准。 */
export function prepareReplayCorrections(db: RunnerDatabase, events: SourceEventLine[], labels: ReplayCorrectionLabel[], projects: ReplayProject[]) {
  const byEvent = new Map(events.map(event => [event.id, event]));
  const byChat = new Map<string, TimedLabel[]>();
  const projectIds = new Map<string, string>();
  for (const project of projects) {
    projectIds.set(project.id.toLowerCase(), project.id);
    if (project.name) projectIds.set(project.name.toLowerCase(), project.id);
  }
  for (const label of labels) {
    if (!TRIAGE_CONCLUSIONS.includes(label.conclusion) || !label.event_ids.length) throw new Error("invalid replay correction label");
    const messages = label.event_ids.map(id => byEvent.get(id));
    const first = messages[0];
    if (!first || messages.some(event => !event || event.chat.key !== first.chat.key || event.thread_key !== first.thread_key)) continue;
    let availableAt = label.updated_at === undefined ? -Infinity : Date.parse(label.updated_at);
    for (const event of messages) availableAt = Math.max(availableAt, Date.parse(event!.occurred_at));
    if (!Number.isFinite(availableAt)) throw new Error("invalid replay correction timestamp");
    const key = JSON.stringify([first.chat.key, first.thread_key]);
    if (!byChat.has(key)) byChat.set(key, []);
    byChat.get(key)!.push({ label, availableAt });
  }
  for (const group of byChat.values()) group.sort((a, b) => b.availableAt - a.availableAt);

  return (job: InboxTriageJob) => {
    const queue = byChat.get(JSON.stringify([job.chat.chat_key, job.chat.thread_key]));
    if (!queue?.length || !job.events.length) return;
    const start = Math.min(...job.events.map(event => Date.parse(event.occurred_at)));
    while (queue.length && queue.at(-1)!.availableAt < start) {
      const { label, availableAt } = queue.pop()!;
      // 只关联已在这一轮回放中实际产生结论的消息；生产库的行号与临时库无关。
      const history = db.sqlite.query<PreviousDecision, [number, string]>(
        `select d.id, d.triage_run_id, d.conclusion, d.event_ids_json from external_events e
         join inbox_decisions d on d.id=e.inbox_decision_id
         where e.inbox_chat_id=? and e.external_id in (select value from json_each(?)) order by d.id desc`
      ).all(job.chat.id, JSON.stringify(label.event_ids));
      if (history.length !== new Set(label.event_ids).size) continue;
      const predicted = PREDICTION_PRIORITY.find(conclusion => history.some(row => row.conclusion === conclusion));
      const decision = history.find(row => row.conclusion === predicted);
      if (!decision) continue;
      const project = label.project.trim();
      upsertInboxTriageAnnotation(db, {
        triage_run_id: decision.triage_run_id, inbox_chat_id: job.chat.id, expected_conclusion: label.conclusion,
        expected_project: projectIds.get(project.toLowerCase()) ?? project, note: label.note, predicted_conclusion: decision.conclusion,
        event_ids: JSON.parse(decision.event_ids_json), actor: "user:replay"
      }, new Date(availableAt));
    }
  };
}
