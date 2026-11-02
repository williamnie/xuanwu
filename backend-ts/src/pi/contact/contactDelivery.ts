/**
 * TD-6 3.5 / 4.3：经联系我渠道发消息。
 *
 * - 三类内容（待决汇总 `pending_digest`、简报 `brief`、Pi 找你 `pi_user_notice`）不经过通知 Agent 改写：
 *   intent 的 payload 带 `delivery_mode = verbatim`，正文原样写入 outbox（只经 `redactSensitiveText`）。
 *   通知 Agent 网关遇到 verbatim intent 也直接放行（agentCommunicationGateway.dispatch.ts）。
 * - 值守（下班）：待决汇总、非紧急的 Pi 找你攒着（intent 决策 aggregate，`flush_after_at` = 下一个上班开始时间）；
 *   紧急照发；简报本身就是出口，照发。
 * - 每日上限：联系我渠道每天（用户时区自然日）最多 `daily_limit` 条，第 `daily_limit` 条附一句"今天先不发了"，
 *   之后的攒到下一份简报（intent 决策 aggregate，error `daily_cap_reached`）。简报不受上限约束。
 * - 下班转上班：当天早报已发出时攒着的内容视为已告知；否则发一条"下班期间攒下的"汇总。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import {
  createPiNotificationIntent,
  listPiNotificationIntents,
  updatePiNotificationIntent,
  type PiNotificationIntent
} from "../../db/repositories/pi/notificationIntents.ts";
import { queueNotificationOutbox } from "../../notifications/notificationOutbox.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString, objectValue } from "../../util/values.ts";
import { zonedDayStart } from "../actions/inboxAutonomySettings.ts";
import { contactRoute, readContactSettings, type ContactSettings } from "./contactSettings.ts";
import { findValidContactRef } from "./contactRefs.ts";
import { getPendingDecision } from "./pendingDecisions.ts";
import { isOnDuty, localDateKey, nextWorkStart, readUserSchedule, type UserSchedule } from "./userSchedule.ts";

export const CONTACT_KINDS = ["pi_user_notice", "pending_digest", "brief", "contact_test"] as const;
export type ContactKind = typeof CONTACT_KINDS[number];
/** 值守时会攒着、上班时补发的类型 */
export const HELD_CONTACT_KINDS: readonly string[] = ["pi_user_notice", "pending_digest"];
export const VERBATIM = "verbatim";
export const DAILY_CAP_ERROR = "daily_cap_reached";
export const CAP_NOTICE = "（今天先不发了，后面的事攒到下一份简报。）";
const HELD_LIST_MAX = 10;

export type ContactMessageInput = {
  kind: ContactKind;
  text: string;
  idempotencyKey: string;
  summary?: string;
  urgent?: boolean;
  payload?: Record<string, unknown>;
  conversationID?: string;
  issueID?: number;
  projectID?: string;
  sourceEventID?: string;
  now?: Date;
  /** 简报、上班补发、测试消息：不受值守约束 */
  bypassHold?: boolean;
  /** 简报：不受每日上限约束 */
  bypassCap?: boolean;
};

export type ContactMessageResult = {
  status: "sent" | "held" | "capped" | "duplicate" | "not_configured";
  intent: PiNotificationIntent | null;
  outboxID: number;
};

export function isContactKind(kind: string): boolean {
  return (CONTACT_KINDS as readonly string[]).includes(kind);
}

export function isVerbatimIntent(intent: Pick<PiNotificationIntent, "payload_json">): boolean {
  return payloadOf(intent).delivery_mode === VERBATIM;
}

export function sendContactMessage(db: RunnerDatabase, input: ContactMessageInput): ContactMessageResult {
  const settings = readContactSettings(db);
  const route = contactRoute(settings);
  if (!route) return { status: "not_configured", intent: null, outboxID: 0 };
  const now = input.now ?? new Date();
  const schedule = readUserSchedule(db);
  let text = redactSensitiveText(cleanString(input.text));
  if (text === "") throw new Error("contact message text is required");
  const base = {
    conversation_id: cleanString(input.conversationID),
    idempotency_key: `contact:${input.idempotencyKey}`,
    issue_id: input.issueID ?? 0,
    kind: input.kind,
    project_id: cleanString(input.projectID),
    requires_user: input.kind === "pending_digest" ? 1 : 0,
    severity: input.urgent ? "urgent" : "info",
    source_event_id: cleanString(input.sourceEventID),
    source_event_type: `contact.${input.kind}`,
    summary: redactSensitiveText(cleanString(input.summary) || text.split("\n", 1)[0]!.slice(0, 200)),
    target_channel: route.channel,
    target_chat_id: route.chatID
  };
  const payload = (content: string) => ({ ...(input.payload ?? {}), content, delivery_mode: VERBATIM, urgent: input.urgent === true });
  if (!input.bypassHold && shouldHold(input, schedule, now)) {
    const intent = createPiNotificationIntent(db, {
      ...base, decision: "aggregate", flush_after_at: nextWorkStart(schedule, now), payload_json: payload(text), state: "aggregated"
    });
    return { status: intent.state === "aggregated" ? "held" : existingStatus(intent), intent, outboxID: intent.sent_outbox_id };
  }
  if (!input.bypassCap) {
    const sent = contactSentToday(db, settings, schedule, now);
    if (sent >= settings.daily_limit) {
      const intent = createPiNotificationIntent(db, {
        ...base, decision: "aggregate", error: DAILY_CAP_ERROR, payload_json: payload(text), state: "aggregated"
      });
      return { status: intent.state === "aggregated" ? "capped" : existingStatus(intent), intent, outboxID: intent.sent_outbox_id };
    }
    if (sent === settings.daily_limit - 1) text = `${text}\n\n${CAP_NOTICE}`;
  }
  const intent = createPiNotificationIntent(db, {
    ...base, decision: "send_now", payload_json: payload(text), ready_at: now.toISOString(), state: "ready"
  });
  if (intent.sent_outbox_id > 0 || intent.state !== "ready") return { status: existingStatus(intent), intent, outboxID: intent.sent_outbox_id };
  return deliverVerbatimIntent(db, intent, now);
}

/** 原样投递一个 verbatim intent：正文来自 payload.content（或网关暂存的 content_seed），不改写。 */
export function deliverVerbatimIntent(db: RunnerDatabase, intent: PiNotificationIntent, now = new Date()): ContactMessageResult {
  const payload = payloadOf(intent);
  const seed = objectValue(payload.agent_communication).content_seed;
  const content = redactSensitiveText(cleanString(payload.content) || cleanString(seed));
  if (content === "" || intent.target_channel === "" || (intent.target_chat_id === "" && intent.target_thread_id === "" && intent.target_message_id === "")) {
    const failed = updatePiNotificationIntent(db, intent.id, { decision: "suppress", error: "verbatim_missing_content_or_target", state: "failed" });
    return { status: "duplicate", intent: failed, outboxID: 0 };
  }
  const queued = queueNotificationOutbox(db, {
    channel: intent.target_channel,
    content,
    createdBy: "contact",
    issueID: intent.issue_id > 0 && db.sqlite.query("select 1 from issues where id=?").get(intent.issue_id) ? intent.issue_id : 0,
    notificationID: `contact:${intent.id}`,
    notificationType: "contact_verbatim",
    projectID: intent.project_id,
    target: { chatID: intent.target_chat_id, messageID: intent.target_message_id, threadID: intent.target_thread_id }
  });
  if (!queued.queued) {
    const duplicate = updatePiNotificationIntent(db, intent.id, { decision: "suppress", error: "duplicate_contact_message", state: "suppressed" });
    return { status: "duplicate", intent: duplicate, outboxID: 0 };
  }
  const sent = updatePiNotificationIntent(db, intent.id, {
    error: "", sent_at: now.toISOString(), sent_outbox_id: queued.outboxID, state: "sent"
  });
  return { status: "sent", intent: sent, outboxID: queued.outboxID };
}

/** 今天（用户时区）已经经联系我渠道发出的条数。 */
export function contactSentToday(db: RunnerDatabase, settings: ContactSettings, schedule: UserSchedule, now: Date): number {
  const dayStart = zonedDayStart(now, schedule.timezone).toISOString();
  return db.sqlite.query<{ n: number }, [string, string, string, string]>(`
    select count(*) as n from pi_notification_intents
    where target_channel=? and target_chat_id=? and state='sent' and sent_outbox_id>0
      and json_valid(payload_json) and json_extract(payload_json, '$.delivery_mode')='${VERBATIM}'
      and julianday(sent_at) >= julianday(?) and julianday(sent_at) <= julianday(?)
  `).get(settings.channel, settings.chat_id, dayStart, now.toISOString())?.n ?? 0;
}

/** 攒着（值守或超上限）、还没告知用户的联系我内容。 */
export function listHeldContactIntents(db: RunnerDatabase): PiNotificationIntent[] {
  return listPiNotificationIntents(db, { state: "aggregated" }).filter((intent) => HELD_CONTACT_KINDS.includes(intent.kind));
}

/** 简报发出后：攒着的 Pi 找你、待决汇总，以及路由到联系我渠道、攒着的其他通知，都算已告知。 */
export function markHeldAsInformed(db: RunnerDatabase, outboxID: number, now: Date, reason: string): number {
  const settings = readContactSettings(db);
  let count = 0;
  for (const intent of listPiNotificationIntents(db, { state: "aggregated" })) {
    const contactKind = HELD_CONTACT_KINDS.includes(intent.kind);
    const onContactRoute = settings.channel !== "" && intent.target_channel === settings.channel && intent.target_chat_id === settings.chat_id &&
      intent.kind !== "digest" && intent.run_group_id === "";
    if (!contactKind && !onContactRoute) continue;
    if (Date.parse(intent.created_at) > now.getTime()) continue;
    updatePiNotificationIntent(db, intent.id, outboxID > 0
      ? { error: reason, sent_at: now.toISOString(), sent_outbox_id: outboxID, state: "sent" }
      : { decision: "suppress", error: reason, state: "suppressed" });
    count++;
  }
  return count;
}

export type HeldFlushResult = { held: number; informed: number; sent: boolean };

/**
 * 4.3 下班转上班：到了 `flush_after_at` 的攒着内容——当天早报已发出则视为已告知；否则发一条"下班期间攒下的"汇总。
 * 超上限攒着的（没有 flush_after_at）只进下一份简报，这里不碰。
 */
export function flushHeldContactIntents(
  db: RunnerDatabase,
  options: { now?: Date; morningBriefSentToday?: (now: Date) => boolean } = {}
): HeldFlushResult {
  const now = options.now ?? new Date();
  const schedule = readUserSchedule(db);
  if (!isOnDuty(schedule, now)) return { held: 0, informed: 0, sent: false };
  const due = listHeldContactIntents(db).filter((intent) =>
    intent.error === "" && intent.flush_after_at !== "" && Date.parse(intent.flush_after_at) <= now.getTime());
  if (due.length === 0) return { held: 0, informed: 0, sent: false };
  const briefed = options.morningBriefSentToday?.(now) ?? morningBriefSentToday(db, schedule, now);
  if (briefed) {
    for (const intent of due) updatePiNotificationIntent(db, intent.id, { decision: "suppress", error: "informed_by_morning_brief", state: "suppressed" });
    return { held: due.length, informed: due.length, sent: false };
  }
  const text = heldSummaryText(db, due, now);
  if (text === "") {
    for (const intent of due) updatePiNotificationIntent(db, intent.id, { decision: "suppress", error: "held_items_already_resolved", state: "suppressed" });
    return { held: due.length, informed: due.length, sent: false };
  }
  const result = sendContactMessage(db, {
    kind: "pending_digest",
    text,
    idempotencyKey: `held_flush:${due.map((intent) => intent.id).sort().join(",")}`,
    summary: "下班期间攒下的",
    payload: { intent_ids: due.map((intent) => intent.id), held_flush: true },
    bypassHold: true,
    now
  });
  if (result.status !== "sent") return { held: due.length, informed: 0, sent: false };
  for (const intent of due) {
    updatePiNotificationIntent(db, intent.id, { error: "", sent_at: now.toISOString(), sent_outbox_id: result.outboxID, state: "sent" });
  }
  return { held: due.length, informed: due.length, sent: true };
}

function heldSummaryText(db: RunnerDatabase, intents: PiNotificationIntent[], now: Date): string {
  const notices = intents.filter((intent) => intent.kind === "pi_user_notice").map((intent) => cleanString(payloadOf(intent).content)).filter(Boolean);
  const refs = new Set<string>();
  for (const intent of intents.filter((item) => item.kind === "pending_digest")) {
    const list = payloadOf(intent).refs;
    if (Array.isArray(list)) for (const ref of list) refs.add(cleanString(objectValue(ref).action_id));
  }
  const pending = [...refs].filter(Boolean).flatMap((ref) => {
    const decision = getPendingDecision(db, ref);
    const short = findValidContactRef(db, ref, now);
    return decision && short ? [`#${short.short_no} ${decision.summary}`] : [];
  });
  const sections: string[] = [];
  if (notices.length > 0) {
    sections.push([`下班期间 Pi 找过你 ${notices.length} 次：`, ...notices.slice(0, HELD_LIST_MAX).map((text) => `- ${text}`)].join("\n"));
  }
  if (pending.length > 0) {
    sections.push([
      `有 ${pending.length} 件事等你决定：`, "", ...pending.slice(0, HELD_LIST_MAX).flatMap((line) => [line, ""]),
      "回复「批准 编号」「驳回 编号」，或「批准 编号 以后自动」。"
    ].join("\n").trim());
  }
  return sections.length === 0 ? "" : [`下班期间攒下的：`, ...sections].join("\n\n");
}

function morningBriefSentToday(db: RunnerDatabase, schedule: UserSchedule, now: Date): boolean {
  const rows = db.sqlite.query<{ created_at: string }, []>(
    "select created_at from pi_briefs where kind='morning' and delivery_status='sent' order by created_at desc limit 3"
  ).all();
  const today = localDateKey(now, schedule.timezone);
  return rows.some((row) => localDateKey(new Date(row.created_at), schedule.timezone) === today);
}

function shouldHold(input: ContactMessageInput, schedule: UserSchedule, now: Date): boolean {
  if (isOnDuty(schedule, now)) return false;
  if (input.kind === "pending_digest") return schedule.off_duty.hold_pending_digest;
  if (input.kind === "pi_user_notice") return schedule.off_duty.hold_notices && input.urgent !== true;
  return false;
}

function existingStatus(intent: PiNotificationIntent): ContactMessageResult["status"] {
  if (intent.state === "aggregated") return intent.error === DAILY_CAP_ERROR ? "capped" : "held";
  return "duplicate";
}

function payloadOf(intent: Pick<PiNotificationIntent, "payload_json">): Record<string, unknown> {
  try {
    return objectValue(JSON.parse(intent.payload_json || "{}"));
  } catch { return {}; }
}
