/** ADR-XW-0098 2.6：提醒内容表 `pi_reminders`。触发由 native Automation 负责，这里只存内容与触达结果。 */
import type { RunnerDatabase } from "../../database.ts";
import { cleanString, stringList } from "../../../util/values.ts";

export type ReminderStatus = "scheduled" | "delivered" | "undeliverable";

export type ReminderRecord = {
  id: number;
  automation_id: string;
  pi_action_id: string;
  title: string;
  summary: string;
  due_at: string;
  source: string;
  project_id: string;
  inbox_chat_id: number;
  evidence_refs: string[];
  status: ReminderStatus;
  attention_item_id: number;
  notification_outbox_id: number;
  delivered_at: string;
  delivery_detail: string;
  created_at: string;
};

export type ReminderInput = {
  automation_id: string;
  pi_action_id?: string;
  title: string;
  summary?: string;
  due_at: string;
  source?: string;
  project_id?: string;
  inbox_chat_id?: number;
  evidence_refs?: string[];
};

const COLUMNS = `id, automation_id, pi_action_id, title, summary, due_at, source, project_id, inbox_chat_id, evidence_refs_json,
  status, attention_item_id, notification_outbox_id, delivered_at, delivery_detail, created_at`;

export function createReminder(db: RunnerDatabase, input: ReminderInput): ReminderRecord {
  const title = cleanString(input.title);
  if (!title) throw new Error("reminder title is required");
  db.sqlite.run(
    `insert into pi_reminders (automation_id, pi_action_id, title, summary, due_at, source, project_id, inbox_chat_id, evidence_refs_json)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [cleanString(input.automation_id), cleanString(input.pi_action_id), title, cleanString(input.summary), cleanString(input.due_at),
      cleanString(input.source), cleanString(input.project_id), Math.max(0, Math.trunc(input.inbox_chat_id ?? 0)),
      JSON.stringify(stringList(input.evidence_refs))]
  );
  return getReminderByAutomation(db, input.automation_id)!;
}

export function getReminderByAutomation(db: RunnerDatabase, automationId: string): ReminderRecord | null {
  const row = db.sqlite.query<Record<string, unknown>, [string]>(`select ${COLUMNS} from pi_reminders where automation_id=?`)
    .get(cleanString(automationId));
  return row ? mapReminder(row) : null;
}

export function markReminderDelivery(
  db: RunnerDatabase, id: number,
  input: { status: Exclude<ReminderStatus, "scheduled">; attention_item_id?: number; notification_outbox_id?: number; detail: string; at: Date }
): ReminderRecord {
  db.sqlite.run(
    `update pi_reminders set status=?, attention_item_id=?, notification_outbox_id=?, delivered_at=?, delivery_detail=? where id=?`,
    [input.status, input.attention_item_id ?? 0, input.notification_outbox_id ?? 0, input.at.toISOString(), input.detail.slice(0, 500), id]
  );
  const row = db.sqlite.query<Record<string, unknown>, [number]>(`select ${COLUMNS} from pi_reminders where id=?`).get(id);
  return mapReminder(row!);
}

/** 周期提醒进入新的一期：记下本期时间，重新置为待触达。 */
export function startReminderOccurrence(db: RunnerDatabase, id: number, dueAt: string): ReminderRecord {
  db.sqlite.run(
    `update pi_reminders set status='scheduled', due_at=?, attention_item_id=0, notification_outbox_id=0, delivered_at='', delivery_detail='' where id=?`,
    [cleanString(dueAt), id]
  );
  const row = db.sqlite.query<Record<string, unknown>, [number]>(`select ${COLUMNS} from pi_reminders where id=?`).get(id);
  return mapReminder(row!);
}

function mapReminder(row: Record<string, unknown>): ReminderRecord {
  let evidence: string[] = [];
  try { evidence = stringList(JSON.parse(String(row.evidence_refs_json ?? "[]"))); } catch { evidence = []; }
  const status = String(row.status ?? "scheduled");
  return {
    id: Number(row.id),
    automation_id: String(row.automation_id ?? ""),
    pi_action_id: String(row.pi_action_id ?? ""),
    title: String(row.title ?? ""),
    summary: String(row.summary ?? ""),
    due_at: String(row.due_at ?? ""),
    source: String(row.source ?? ""),
    project_id: String(row.project_id ?? ""),
    inbox_chat_id: Number(row.inbox_chat_id ?? 0),
    evidence_refs: evidence,
    status: status === "delivered" || status === "undeliverable" ? status : "scheduled",
    attention_item_id: Number(row.attention_item_id ?? 0),
    notification_outbox_id: Number(row.notification_outbox_id ?? 0),
    delivered_at: String(row.delivered_at ?? ""),
    delivery_detail: String(row.delivery_detail ?? ""),
    created_at: String(row.created_at ?? "")
  };
}
