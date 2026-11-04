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
import { bypassOwnerPolicy, ownerNotificationCount, ownerNotificationHold } from "../../notifications/ownerNotificationPolicy.ts";
import { notificationOwnsDelivery, notificationPayload, notificationSubjects } from "../../notifications/notificationSubjects.ts";
import { contactRoute, readContactSettings, type ContactSettings } from "./contactSettings.ts";
import { findValidContactRef } from "./contactRefs.ts";
import { getPendingDecision } from "./pendingDecisions.ts";
import { isOnDuty, readUserSchedule, type UserSchedule } from "./userSchedule.ts";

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
  status: "sent" | "queued" | "held" | "capped" | "duplicate" | "not_configured";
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
  return db.transaction(() => {
    const settings = readContactSettings(db);
    const route = contactRoute(settings);
    if (!route) return { status: "not_configured" as const, intent: null, outboxID: 0 };
    const now = input.now ?? new Date();
    let text = redactSensitiveText(cleanString(input.text));
    if (text === "") throw new Error("contact message text is required");
    const severity = input.urgent ? "urgent" : "info";
    if (!bypassOwnerPolicy(input.kind, severity) && ownerNotificationCount(db, now) === settings.daily_limit - 1) {
      text = `${text}\n\n${CAP_NOTICE}`;
    }
    const hold = ownerNotificationHold(db, { kind: input.kind, severity, channel: route.channel, chatID: route.chatID, now });
    let intent = createPiNotificationIntent(db, {
      conversation_id: cleanString(input.conversationID),
      idempotency_key: retryKey(db, `contact:${input.idempotencyKey}`),
      issue_id: input.issueID ?? 0, kind: input.kind, project_id: cleanString(input.projectID),
      requires_user: input.kind === "pending_digest" ? 1 : 0, severity,
      source_event_id: cleanString(input.sourceEventID), source_event_type: `contact.${input.kind}`,
      summary: redactSensitiveText(cleanString(input.summary) || text.split("\n", 1)[0]!.slice(0, 200)),
      target_channel: route.channel, target_chat_id: route.chatID,
      payload_json: { ...(input.payload ?? {}), content: text, delivery_mode: VERBATIM, urgent: input.urgent === true },
      decision: hold ? "aggregate" : "send_now", state: hold ? "aggregated" : "ready",
      error: hold?.reason === DAILY_CAP_ERROR ? DAILY_CAP_ERROR : "",
      flush_after_at: hold?.until || "", ready_at: hold ? "" : now.toISOString()
    });
    if (!hold && intent.state === "aggregated" && intent.sent_outbox_id === 0) intent = updatePiNotificationIntent(db, intent.id, { state: "ready", decision: "send_now", error: "", flush_after_at: "" });
    if (intent.sent_outbox_id > 0 || intent.state !== "ready") return { status: existingStatus(db, intent), intent, outboxID: intent.sent_outbox_id };
    return deliverVerbatimIntent(db, intent, now);
  }).immediate();
}

/** 原样消息仍经同一预算门；入队和真实送达分开，不据 intent.sent 推断收件人已看到。 */
export function deliverVerbatimIntent(db: RunnerDatabase, supplied: PiNotificationIntent, now = new Date()): ContactMessageResult {
  return db.transaction(() => {
    const intent = listPiNotificationIntents(db).find(item => item.id === supplied.id) ?? supplied;
    if (intent.sent_outbox_id > 0) return { status: existingStatus(db, intent), intent, outboxID: intent.sent_outbox_id };
    const payload = payloadOf(intent);
    const seed = objectValue(payload.agent_communication).content_seed;
    const content = redactSensitiveText(cleanString(payload.content) || cleanString(seed));
    if (content === "" || intent.target_channel === "" || (intent.target_chat_id === "" && intent.target_thread_id === "" && intent.target_message_id === "")) {
      const failed = updatePiNotificationIntent(db, intent.id, { decision: "suppress", error: "verbatim_missing_content_or_target", state: "failed" });
      return { status: "duplicate" as const, intent: failed, outboxID: 0 };
    }
    const hold = ownerNotificationHold(db, { kind: intent.kind, severity: intent.severity, channel: intent.target_channel, chatID: intent.target_chat_id, now });
    if (hold) {
      const held = updatePiNotificationIntent(db, intent.id, { decision: "aggregate", state: "aggregated", flush_after_at: hold.until, error: hold.reason === DAILY_CAP_ERROR ? DAILY_CAP_ERROR : "" });
      return { status: hold.reason === DAILY_CAP_ERROR ? "capped" as const : "held" as const, intent: held, outboxID: 0 };
    }
    const queued = queueNotificationOutbox(db, {
      channel: intent.target_channel, content, createdBy: "contact",
      issueID: intent.issue_id > 0 && db.sqlite.query("select 1 from issues where id=?").get(intent.issue_id) ? intent.issue_id : 0,
      notificationID: `contact:${intent.id}`, notificationType: "contact_verbatim", projectID: intent.project_id,
      target: { chatID: intent.target_chat_id, messageID: intent.target_message_id, threadID: intent.target_thread_id }
    });
    if (!queued.queued) return { status: "duplicate" as const, intent, outboxID: 0 };
    const pending = updatePiNotificationIntent(db, intent.id, {
      error: "", sent_at: now.toISOString(), sent_outbox_id: queued.outboxID, state: "queued"
    });
    return { status: "queued" as const, intent: pending, outboxID: queued.outboxID };
  }).immediate();
}

/** 兼容调用名；预算包含普通主动通知在途预留，绝不代表这些消息已送达。 */
export function contactSentToday(db: RunnerDatabase, _settings: ContactSettings, _schedule: UserSchedule, now: Date): number {
  return ownerNotificationCount(db, now);
}

/** 失败必须有明确无回执的 outbox 证据；未知、在途和已送达均复用原责任。 */
function retryKey(db: RunnerDatabase, base: string): string {
  let key = base;
  for (;;) {
    const row = db.sqlite.query<{ id: string; status: string; provider_request_ref: string }, [string]>(`
      select i.id,o.status,o.provider_request_ref from pi_notification_intents i
      left join sync_outbox o on o.id=i.sent_outbox_id where i.idempotency_key=?
    `).get(key);
    if (!row || row.status !== "failed" || row.provider_request_ref) return key;
    key = `${base}:retry:${row.id}`;
  }
}

/** outbox 是送达权威；旧版本把入队写成 sent 的记录也在这里纠正。 */
export function reconcileContactDeliveries(db: RunnerDatabase, now = new Date()): number {
  return db.transaction(() => {
    let informed = 0;
    for (const intent of listPiNotificationIntents(db)) {
      if (!isVerbatimIntent(intent) || intent.sent_outbox_id <= 0) continue;
      const outbox = outboxReceipt(db, intent.sent_outbox_id);
      if (!outbox) continue;
      const delivered = outbox.status === "sent";
      const failed = outbox.status === "failed" && !outbox.provider_request_ref;
      const state = delivered ? "sent" : failed ? "failed" : "queued";
      if (intent.state !== state) updatePiNotificationIntent(db, intent.id, {
        state, ...(delivered ? { sent_at: outbox.sent_at || now.toISOString() } : {})
      });
      const payload = payloadOf(intent);
      const briefID = Number(payload.brief_id);
      if (Number.isSafeInteger(briefID) && briefID > 0) db.sqlite.run("update pi_briefs set delivery_status=? where id=?", [state, briefID]);
      if (delivered) informed += markHeldAsInformed(db, intent.sent_outbox_id, now, `informed_by:${intent.id}`);
    }
    return informed;
  }).immediate();
}

function outboxReceipt(db: RunnerDatabase, id: number) {
  return db.sqlite.query<{ status: string; provider_request_ref: string; sent_at: string }, [number]>(
    "select status,provider_request_ref,sent_at from sync_outbox where id=?"
  ).get(id);
}

/** 在途汇总已经承担这些成员的发送；失败才释放，unknown 不能另发。 */
export function coveredContactIntentIDs(db: RunnerDatabase): Set<string> {
  const covered = new Set<string>();
  for (const intent of listPiNotificationIntents(db)) {
    if (intent.sent_outbox_id <= 0 || !notificationOwnsDelivery(db, intent)) continue;
    const ids = payloadOf(intent).covered_intent_ids;
    if (Array.isArray(ids)) for (const id of ids) covered.add(cleanString(id));
  }
  return covered;
}

/** 攒着（值守或超上限）、还没告知用户的联系我内容。 */
export function listHeldContactIntents(db: RunnerDatabase): PiNotificationIntent[] {
  const target = contactRoute(readContactSettings(db));
  if (!target) return [];
  const covered = coveredContactIntentIDs(db);
  return listPiNotificationIntents(db, { state: "aggregated" }).filter(intent =>
    HELD_CONTACT_KINDS.includes(intent.kind) && intent.target_channel === target.channel &&
    intent.target_chat_id === target.chatID && !covered.has(intent.id));
}

/** 只结算成功汇总正文中的快照成员，不把后来新来的内容或别的目标吞掉。 */
export function markHeldAsInformed(db: RunnerDatabase, outboxID: number, now: Date, reason: string): number {
  if (outboxID <= 0 || outboxReceipt(db, outboxID)?.status !== "sent") return 0;
  const parents = listPiNotificationIntents(db).filter(intent => intent.sent_outbox_id === outboxID);
  let count = 0;
  for (const parent of parents) {
    const ids = payloadOf(parent).covered_intent_ids;
    if (!Array.isArray(ids)) continue;
    const covered = new Set(ids.map(cleanString));
    for (const intent of listPiNotificationIntents(db, { state: "aggregated" })) {
      if (!covered.has(intent.id) || intent.target_channel !== parent.target_channel || intent.target_chat_id !== parent.target_chat_id) continue;
      updatePiNotificationIntent(db, intent.id, { error: reason, sent_at: now.toISOString(), sent_outbox_id: outboxID, state: "sent" });
      count++;
    }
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
  const informed = reconcileContactDeliveries(db, now);
  return db.transaction(() => {
    if (!isOnDuty(readUserSchedule(db), now)) return { held: 0, informed, sent: false };
    const due = listHeldContactIntents(db).filter(intent => intent.flush_after_at !== "" && Date.parse(intent.flush_after_at) <= now.getTime());
    if (due.length === 0) return { held: 0, informed, sent: false };
    const snapshot = heldSummary(db, due, now);
    if (snapshot.text === "") return { held: due.length, informed, sent: false };
    const result = sendContactMessage(db, {
      kind: "pending_digest", text: snapshot.text,
      idempotencyKey: `held_flush:${snapshot.covered.join(",")}`,
      summary: "下班期间攒下的",
      payload: { covered_intent_ids: snapshot.covered, notification_subjects: snapshot.subjects, held_flush: true },
      now
    });
    return { held: due.length, informed, sent: result.status === "sent" };
  }).immediate();
}

function heldSummary(db: RunnerDatabase, intents: PiNotificationIntent[], now: Date) {
  const notices = intents.filter(intent => intent.kind === "pi_user_notice").slice(0, HELD_LIST_MAX);
  const digests = intents.filter(intent => intent.kind === "pending_digest").slice(0, 1);
  const refs = [...new Set(digests.flatMap(intent => notificationSubjects(intent.kind, payloadOf(intent))))];
  const pending = refs.flatMap(ref => {
    const decision = getPendingDecision(db, ref);
    const short = findValidContactRef(db, ref, now);
    return decision && short ? [{ ref, line: `#${short.short_no} ${decision.summary}` }] : [];
  });
  const subjects = pending.map(item => item.ref);
  const shown = new Set(subjects);
  const covered = [...notices.map(intent => intent.id), ...digests.filter(intent => {
    const members = notificationSubjects(intent.kind, payloadOf(intent));
    return members.length > 0 && members.every(ref => shown.has(ref) || !getPendingDecision(db, ref));
  }).map(intent => intent.id)].sort();
  const sections: string[] = [];
  if (notices.length) sections.push([`下班期间 Pi 找过你 ${notices.length} 次：`, ...notices.map(intent => `- ${cleanString(payloadOf(intent).content)}`)].join("\n"));
  if (pending.length) sections.push([`有 ${pending.length} 件事等你决定：`, "", ...pending.flatMap(item => [item.line, ""]),
    readContactSettings(db).user_id ? "回复「批准 编号」「驳回 编号」，或「批准 编号 以后自动」。" : "请到网页待我处理确认；绑定本人后可在这里回复批准编号。"].join("\n").trim());
  return { text: sections.length ? [`下班期间攒下的：`, ...sections].join("\n\n") : "", covered, subjects };
}

function existingStatus(db: RunnerDatabase, intent: PiNotificationIntent): ContactMessageResult["status"] {
  if (intent.sent_outbox_id > 0) {
    const receipt = outboxReceipt(db, intent.sent_outbox_id);
    if (receipt?.status === "sent") return "sent";
    if (receipt && (receipt.status !== "failed" || receipt.provider_request_ref)) return "queued";
  }
  if (intent.state === "aggregated") return intent.error === DAILY_CAP_ERROR ? "capped" : "held";
  return "duplicate";
}

function payloadOf(intent: Pick<PiNotificationIntent, "payload_json">): Record<string, unknown> {
  return notificationPayload(intent);
}
