import type { RunnerDatabase } from "../../db/database.ts";
import type { AttentionRecord } from "../../domain/attention/contracts.ts";
import { mapAlert, type PiGuardianAlert } from "../../db/repositories/pi/guardianAlerts.ts";
import { mapPiAction, type PiAction } from "../../db/repositories/pi/actionsModel.ts";
import { positiveID, projectActionNotification, type ActionNotificationRow } from "./commandCenterApi.piActionAttentionDetails.ts";
import { parseObject as safeRecord } from "../../util/json.ts";

export type AttentionDetailSources = ReturnType<typeof loadAttentionDetailSources>;
export function loadAttentionDetailSources(db: RunnerDatabase, items: AttentionRecord[]) {
  const guardians = new Map<string, PiGuardianAlert>(), actions = new Map<string, PiAction>();
  const refs = (authority: string) => [...new Set(items.flatMap((item) => item.source_refs
    .filter((ref) => ref.authority === authority).map((ref) => ref.local_id)))];
  function readIDs<T>(table: string, ids: Array<string | number>, read: (row: Record<string, unknown>) => T, columns = "*"): T[] {
    const result: T[] = [];
    for (let offset = 0; offset < ids.length; offset += 500) {
      const chunk = ids.slice(offset, offset + 500);
      result.push(...db.sqlite.query<Record<string, unknown>, Array<string | number>>(
        `select ${columns} from ${table} where id in (${chunk.map(() => "?").join(",")})`
      ).all(...chunk).map(read));
    }
    return result;
  }
  for (const row of readIDs("pi_guardian_alerts", refs("pi_guardian_alerts"), mapAlert)) guardians.set(row.id, row);
  for (const row of readIDs("pi_actions", refs("pi_actions"), mapPiAction)) actions.set(row.id, row);
  const targetIDs = new Map<string, number>(), sessionIDs = new Map<string, string>();
  for (const action of actions.values()) {
    const payload = safeRecord(action.payload_json);
    targetIDs.set(action.id, positiveID(action.issue_id) || positiveID(payload.issue_id));
    if (!targetIDs.get(action.id)) {
      const session = typeof payload.provider_session_id === "string" ? payload.provider_session_id.trim() : "";
      if (session) sessionIDs.set(action.id, session);
    }
  }
  const sessions = [...new Set(sessionIDs.values())], issuesBySession = new Map<string, number>();
  for (let offset = 0; offset < sessions.length; offset += 500) {
    const chunk = sessions.slice(offset, offset + 500);
    for (const row of db.sqlite.query<{ provider_session_id: string; issue_id: number }, string[]>(`select * from (
      select provider_session_id,issue_id,row_number() over(partition by provider_session_id order by updated_at desc) as _rank
      from agent_sessions where provider_session_id in (${chunk.map(() => "?").join(",")})
    ) where _rank=1`).all(...chunk)) issuesBySession.set(row.provider_session_id, row.issue_id);
  }
  for (const [actionID, session] of sessionIDs) targetIDs.set(actionID, positiveID(issuesBySession.get(session)));
  const issueIDs = [...new Set(targetIDs.values())].filter((id) => id > 0);
  const issues = new Map(readIDs("issues", issueIDs, (row) => ({ id: Number(row.id), status: row.status as string, updated_at: row.updated_at as string }), "id,status,updated_at")
    .map((row) => [row.id, row]));
  const targets = new Map([...targetIDs].map(([id, issueID]) => [id, {
    issueID, issueStatus: issues.get(issueID)?.status.trim() ?? "", updatedAt: issues.get(issueID)?.updated_at.trim() ?? ""
  }]));
  const notifications = new Map<string, ReturnType<typeof projectActionNotification>>();
  const actionIDs = [...actions.keys()];
  for (let offset = 0; offset < actionIDs.length; offset += 500) {
    const chunk = actionIDs.slice(offset, offset + 500);
    const rows = db.sqlite.query<ActionNotificationRow & { source_event_id: string }, string[]>(`
      select intent.source_event_id,intent.state,intent.error,intent.sent_outbox_id,
        outbox.status as outbox_status,outbox.last_error as outbox_error
      from (select source_event_id,state,error,sent_outbox_id,
        row_number() over(partition by source_event_id order by created_at desc,id desc) as _rank
        from pi_notification_intents where kind='pi_action_pending' and source_event_id in (${chunk.map(() => "?").join(",")})
      ) intent left join sync_outbox outbox on outbox.id=intent.sent_outbox_id where intent._rank=1
    `).all(...chunk);
    for (const row of rows) notifications.set(row.source_event_id, projectActionNotification(row));
  }
  for (const id of actionIDs) if (!notifications.has(id)) notifications.set(id, projectActionNotification(null));
  return { guardians, actions, targets, notifications };
}
