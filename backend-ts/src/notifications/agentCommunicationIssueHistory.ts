import type { RunnerDatabase } from "../db/database.ts";
import type { PiNotificationIntent } from "../db/repositories/pi.ts";
import { redactSensitiveText } from "../util/redact.ts";
import { communicationEnvelope } from "./agentCommunicationGateway.intent.ts";
import { parseObject as safePayload } from "../util/json.ts";

type IssueExchange = { issue_id: number; user_message: string; assistant_reply: string };

// 通知会话与 IM 会话独立。只取同一聊天/话题中、本次阻塞以后已送达且能定位到该 Issue 的往来。
export function notificationIssueExchanges(db: RunnerDatabase, intent: PiNotificationIntent): IssueExchange[] {
  if (!["digest", "pi_needs_user", "needs_user"].includes(intent.kind)) return [];
  const { channel, target } = communicationEnvelope(intent);
  const issues = safePayload(intent.payload_json).issues;
  if (!target.chatID) return [];
  const ids = intent.kind === "digest"
    ? (Array.isArray(issues) ? issues.filter(item => item?.bucket === "needs_user").map(item => item.issue_id) : [])
    : [intent.issue_id];
  const exchanges: IssueExchange[] = [];
  for (const id of ids.slice(0, 8)) {
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    const reference = `*#${id}[^0-9]*`;
    const rows = db.sqlite.query<{ user_message: string; assistant_reply: string },
      [number, string, string, string, string, string, string, number, string, string]>(`
      with blocker as (
        select e.created_at, json_extract(e.payload,'$.status') as status
        from issues i join issue_events e on e.issue_id=i.id
        where i.id=? and i.project_id=? and i.status='needs_user' and e.type='issue.status_changed'
        order by e.id desc limit 1
      )
      select e.content as user_message, o.content as assistant_reply from sync_outbox o
      join external_events e on e.id=o.external_event_id and e.source=o.source
      join blocker b on b.status='needs_user' and julianday(e.received_at)>=julianday(b.created_at)
      where o.source=? and o.target_chat_id=? and o.target_thread_id=? and o.status='sent'
        and o.project_id in ('', ?) and e.project_id in ('', ?)
        and o.operation_kind='im_reply' and o.created_by='im-channel-runtime' and o.content not like '[reaction:%'
        and (o.issue_id=? or (o.content || ' ') glob ? or (e.content || ' ') glob ?)
      order by e.id desc, o.id desc limit 3
    `).all(id, intent.project_id, channel, target.chatID, target.threadID, intent.project_id, intent.project_id, id, reference, reference);
    for (const row of rows) exchanges.push({ issue_id: id,
      user_message: redactSensitiveText(row.user_message).slice(0, 500),
      assistant_reply: redactSensitiveText(row.assistant_reply).slice(0, 500) });
  }
  return exchanges;
}
