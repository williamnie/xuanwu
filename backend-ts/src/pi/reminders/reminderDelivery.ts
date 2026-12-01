/**
 * ADR-XW-0098 2.6：提醒到期只触达用户，不建 Issue、不启动 Run。
 *
 * - `reminder.create` 建一个 native Automation（触发与租约的权威，workflow_ref 为下面的提醒标记），
 *   内容与证据存 `pi_reminders`；有项目时归属项目，没有项目时归属本机控制面（不再要求 project_id）。
 * - 到期时 `deliverDueReminder`：
 *   1. 写一条 Attention 条目（primary_intent `reminder_due`），这是一定能到的触达面；
 *   2. 优先使用用户明确选择的主联系会话，未选择时兼容 `reminders.notify_route`，经统一通知管线立即推送（不受静默聚合影响，
 *      TD-6：提醒是用户自己设的时间，照发）。
 *   **永远不发到引起提醒的外部会话**：那是第三方，提醒只给用户本人。
 * - 两个触达面都没有时，提醒记为 undeliverable，自动化运行记失败，便于在运行记录里看到。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { recordReminderLedger } from "../brain/brainLedgerHooks.ts";
import type { AutomationDefinition } from "../../domain/automation/contracts.ts";
import { createContextBundle } from "../../db/repositories/contextBundles.ts";
import { createAttentionInboxItem, createIntakeRun } from "../../db/repositories/intakeRuns.ts";
import { getReminderByAutomation, markReminderDelivery, startReminderOccurrence, type ReminderRecord } from "../../db/repositories/pi/reminders.ts";
import { routeNotification } from "../../notifications/unifiedNotificationPipeline.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString } from "../../util/values.ts";
import { contactRoute, readContactSettings } from "../contact/contactSettings.ts";

import { REMINDER_NOTIFY_WORKFLOW_REF } from "./reminderContract.ts";

import { hasAppPushRecipient } from "../../app/appPushRecipients.ts";
import { deliverAppContactMessage } from "../contact/appContactDelivery.ts";
import { bt } from "../../i18n/text.ts";
export { REMINDER_NOTIFY_WORKFLOW_REF, REMINDER_PERMISSION_POLICY_REF } from "./reminderContract.ts";
export const REMINDER_DUE_INTENT = "reminder_due";
export const REMINDER_SKILL_ID = "reminder.notify.v1";
export const REMINDER_NOTIFY_ROUTE_KEY = "reminders.notify_route";

export type ReminderNotifyRoute = { channel: string; chat_id: string; thread_id: string };

export function isReminderAutomation(automation: Pick<AutomationDefinition, "workflow_ref">): boolean {
  return automation.workflow_ref === REMINDER_NOTIFY_WORKFLOW_REF;
}

export function readReminderNotifyRoute(db: RunnerDatabase): ReminderNotifyRoute | null {
  const row = db.sqlite.query<{ value: string }, [string]>("select value from app_preferences where key=?").get(REMINDER_NOTIFY_ROUTE_KEY);
  try {
    const parsed = JSON.parse(row?.value || "null") as Record<string, unknown> | null;
    const channel = cleanString(parsed?.channel);
    const chatId = cleanString(parsed?.chat_id);
    return channel && chatId ? { channel, chat_id: chatId, thread_id: cleanString(parsed?.thread_id) } : null;
  } catch { return null; }
}

/** 写入或清除（null）个人通知路由。 */
export function writeReminderNotifyRoute(db: RunnerDatabase, route: ReminderNotifyRoute | null, now = new Date()): ReminderNotifyRoute | null {
  if (route === null) {
    db.sqlite.run("delete from app_preferences where key=?", [REMINDER_NOTIFY_ROUTE_KEY]);
    return null;
  }
  const value = { channel: cleanString(route.channel), chat_id: cleanString(route.chat_id), thread_id: cleanString(route.thread_id) };
  if (!value.channel || !value.chat_id) throw new Error("notify_route requires channel and chat_id");
  db.sqlite.run(
    "insert into app_preferences (key, value, updated_at) values (?, ?, ?) on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at",
    [REMINDER_NOTIFY_ROUTE_KEY, JSON.stringify(value), now.toISOString()]
  );
  return value;
}

export type ReminderDeliveryResult = { archive?: boolean; outcome: "succeeded" | "skipped"; detail: string };

/**
 * 自动化执行器调用：到期触达。已触达过的提醒（重试、重复运行）不再重复触达。
 * 周期提醒（cron）传入本次的 occurrence（run.scheduled_for）：每个周期各触达一次，内容行的 due_at 记最近一期。
 * 一次性提醒触达后归档，和一次性定时入队一致，列表不堆积。
 */
export function deliverDueReminder(
  db: RunnerDatabase, automation: AutomationDefinition, now = new Date(), occurrence = ""
): ReminderDeliveryResult {
  const stored = getReminderByAutomation(db, automation.id);
  if (!stored) throw new Error(`reminder content for ${automation.id} is missing`);
  const recurring = occurrence !== "";
  const reminder = recurring && stored.due_at !== occurrence ? startReminderOccurrence(db, stored.id, occurrence) : stored;
  if (reminder.status === "delivered") {
    return { archive: !recurring, outcome: "skipped", detail: `reminder ${reminder.id} already delivered` };
  }
  const late = Date.parse(reminder.due_at) < now.getTime() - 5 * 60_000;
  const attentionId = attentionFor(db, reminder, late, now);
  const outboxId = notify(db, reminder, late, now, recurring);
  // T1 第 2 步：没有联系渠道、也没有 reminders.notify_route，但有 App 设备时，写进 App 对话流。
  const appMessageId = outboxId === null && hasAppPushRecipient(db) ? deliverAppContactMessage(db, {
    idempotencyKey: `reminder:${reminder.id}:${reminder.due_at}`, text: reminderText(reminder, late), sourceKind: "reminder_due",
    summary: redactSensitiveText(bt("b.pi.reminders.reminderDelivery.1", { title: reminder.title })), projectID: reminder.project_id || undefined,
    sourceEventID: `reminder:${reminder.id}`, payload: { reminder_id: reminder.id, automation_id: reminder.automation_id }, now
  }).messageID : "";
  if (attentionId === 0 && outboxId === null && !appMessageId) {
    markReminderDelivery(db, reminder.id, { status: "undeliverable", detail: "no evidence for Attention and no notify_route configured", at: now });
    throw new Error("reminder has no delivery surface: configure reminders.notify_route");
  }
  const detail = [attentionId ? `attention=${attentionId}` : "", outboxId !== null ? `notification_outbox=${outboxId}` : "", appMessageId ? `app_message=${appMessageId}` : "", late ? "late" : ""]
    .filter(Boolean).join("; ");
  markReminderDelivery(db, reminder.id, { status: "delivered", attention_item_id: attentionId, notification_outbox_id: outboxId ?? 0, detail, at: now });
  recordReminderLedger(db, reminder);
  return { archive: !recurring, outcome: "succeeded", detail: `reminder ${reminder.id} delivered: ${detail}` };
}

function reminderText(reminder: ReminderRecord, late: boolean): string {
  const lines = [bt("b.pi.reminders.reminderDelivery.2", { title: reminder.title })];
  if (reminder.summary && reminder.summary !== reminder.title) lines.push(reminder.summary);
  if (late) lines.push(bt("b.pi.reminders.reminderDelivery.3", { due_at: reminder.due_at }));
  return redactSensitiveText(lines.join("\n"));
}

function attentionFor(db: RunnerDatabase, reminder: ReminderRecord, late: boolean, now: Date): number {
  const eventIds = reminder.evidence_refs.map((ref) => /^external_event:(\d+)$/.exec(ref)?.[1]).filter(Boolean).map(Number);
  if (eventIds.length === 0) return 0;
  const source = reminder.source || "reminder";
  const bundle = createContextBundle(db, {
    source, created_by: "system", reason: "reminder_due", trigger: "schedule", event_refs: eventIds,
    window: { from: reminder.due_at, to: now.toISOString() }, source_query: { reminder_id: reminder.id, automation_id: reminder.automation_id }
  }, now);
  const run = createIntakeRun(db, {
    bundle_id: bundle.id, skill_id: REMINDER_SKILL_ID, status: "succeeded", input_summary: { reminder_id: reminder.id }
  }, now);
  return createAttentionInboxItem(db, {
    source, bundle_id: bundle.id, intake_run_id: run.id,
    title: redactSensitiveText(bt("b.pi.reminders.reminderDelivery.2", { title: reminder.title })),
    summary: reminderText(reminder, late),
    primary_intent: REMINDER_DUE_INTENT, suggested_actions: ["acknowledge"], confidence: 1, urgency: "high",
    evidence_refs: reminder.evidence_refs,
    target_hints: reminder.project_id ? [{ kind: "project", id: reminder.project_id, confidence: 1 }] : [],
    schema_item: { reminder_id: reminder.id, automation_id: reminder.automation_id, due_at: reminder.due_at, inbox_chat_id: reminder.inbox_chat_id }
  }, now).id;
}

/** 返回 outbox id；没有配置路由时返回 null（未推送），推送被去重或暂存时返回 0。 */
function notify(db: RunnerDatabase, reminder: ReminderRecord, late: boolean, now: Date, recurring: boolean): number | null {
  const contact = contactRoute(readContactSettings(db));
  const route = contact
    ? { channel: contact.channel, chat_id: contact.chatID!, thread_id: "" }
    : readReminderNotifyRoute(db);
  if (!route) return null;
  const result = routeNotification(db, {
    content: reminderText(reminder, late),
    decision: "send_now",
    idempotencyKey: `reminder_due:${reminder.id}${occurrenceSuffix(reminder, recurring)}`,
    kind: "reminder_due",
    notificationID: `reminder:${reminder.id}${occurrenceSuffix(reminder, recurring)}`,
    notificationType: "reminder_due_notification",
    now,
    payload: { reminder_id: reminder.id, automation_id: reminder.automation_id },
    projectID: reminder.project_id || undefined,
    requiresUser: true,
    routes: [{ channel: route.channel, chatID: route.chat_id, threadID: route.thread_id || undefined }],
    severity: "actionable",
    sourceEventID: `reminder:${reminder.id}`,
    sourceEventType: "reminder.due",
    summary: bt("b.pi.reminders.reminderDelivery.4", { redactSensitiveText: redactSensitiveText(reminder.title) })
  })[0];
  return result?.outboxID ?? 0;
}

/** 周期提醒的通知去重键带上本期时间；一次性提醒保持原键。 */
function occurrenceSuffix(reminder: ReminderRecord, recurring: boolean): string {
  return recurring ? `:${reminder.due_at}` : "";
}
