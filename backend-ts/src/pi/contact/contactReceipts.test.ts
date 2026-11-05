import { describe, expect, test } from "bun:test";
import { listPiNotificationIntents } from "../../db/repositories/pi/notificationIntents.ts";
import { createBrief, getBrief, runBriefSchedulerOnce } from "../briefs/briefs.ts";
import { assignContactRef } from "./contactRefs.ts";
import { runPendingDigestOnce } from "./pendingDigest.ts";
import { writeContactSettings } from "./contactSettings.ts";
import { writeUserSchedule } from "./userSchedule.ts";
import { listHeldContactIntents, reconcileContactDeliveries, sendContactMessage, flushHeldContactIntents } from "./contactDelivery.ts";
import { routeNotification } from "../../notifications/unifiedNotificationPipeline.ts";
import { CHAT, configure, contactFixture, ON_DUTY, OFF_DUTY, SH } from "../../http/pi/piContact.testFixture.ts";
import { useProcessTimeZone } from "../../testing/timeZone.ts";

// 用例按 Asia/Shanghai 写的作息与时刻；用户未选时区时默认随服务器时区。
useProcessTimeZone("Asia/Shanghai");

const setup = contactFixture("contact-receipts-");
const fallback = async () => { throw new Error("no model"); };

function receipt(f: Awaited<ReturnType<typeof setup>>, id: number, status: string, ref = "") {
  f.db.sqlite.run("update sync_outbox set status=?,provider_request_ref=?,sent_at=? where id=?", [status, ref, ON_DUTY.toISOString(), id]);
}
function notice(f: Awaited<ReturnType<typeof setup>>, key = "a", now = OFF_DUTY) {
  return sendContactMessage(f.db, { kind: "pi_user_notice", text: `消息 ${key}`, idempotencyKey: key, now });
}

describe("contact delivery receipts", () => {
  test("a model mentioning #12 does not prove that the distinct #1 item was included", async () => {
    const f = await setup(); configure(f);
    const first = f.inboxProposal({ summary: "同名事项" });
    assignContactRef(f.db, `proposal:${first.id}`, ON_DUTY);
    for (let n = 0; n < 10; n++) assignContactRef(f.db, `proposal:placeholder-${n}`, ON_DUTY);
    const second = f.inboxProposal({ summary: "同名事项" });
    expect(assignContactRef(f.db, `proposal:${second.id}`, ON_DUTY).short_no).toBe(12);
    const brief = await createBrief(f.db, { kind: "manual", now: ON_DUTY,
      write: async ({ facts }) => `#12 ${facts.pending[0]!.summary}` });
    expect(brief.generated_by).toBe("facts_only");
    expect(brief.body).toContain("#1 ");
    expect(brief.body).toContain("#12 ");
  });

  test("an uncertain failure with a provider receipt keeps its daily budget reservation", async () => {
    const f = await setup(); configure(f, { daily_limit: 1 });
    const first = notice(f, "first", ON_DUTY);
    receipt(f, first.outboxID, "failed", "possibly-delivered");
    expect(notice(f, "second", ON_DUTY).status).toBe("capped");
    receipt(f, first.outboxID, "failed", "");
    expect(notice(f, "third", ON_DUTY).status).toBe("queued");
  });

  test("queued is not sent; historical sent intents still follow the outbox receipt", async () => {
    const f = await setup(); configure(f);
    const result = notice(f, "queued", ON_DUTY);
    expect(result.status).toBe("queued");
    f.db.sqlite.run("update pi_notification_intents set state='sent' where id=?", [result.intent!.id]);
    reconcileContactDeliveries(f.db, ON_DUTY);
    expect(listPiNotificationIntents(f.db)[0]!.state).toBe("queued");
    receipt(f, result.outboxID, "sent", "provider-receipt");
    reconcileContactDeliveries(f.db, ON_DUTY);
    expect(listPiNotificationIntents(f.db)[0]!.state).toBe("sent");
  });

  test("a definite failure can retry the same message; unknown and inflight keep the original responsibility", async () => {
    const f = await setup(); configure(f);
    const initial = notice(f, "retry", ON_DUTY);
    receipt(f, initial.outboxID, "unknown");
    expect(notice(f, "retry", ON_DUTY).outboxID).toBe(initial.outboxID);
    receipt(f, initial.outboxID, "failed", "possibly-delivered");
    expect(notice(f, "retry", ON_DUTY).outboxID).toBe(initial.outboxID);
    receipt(f, initial.outboxID, "failed");
    reconcileContactDeliveries(f.db, ON_DUTY);
    const retry = notice(f, "retry", ON_DUTY);
    expect(retry.status).toBe("queued");
    expect(retry.outboxID).not.toBe(initial.outboxID);
    expect(notice(f, "retry", ON_DUTY).outboxID).toBe(retry.outboxID);
  });

  test("brief failure releases only its snapshot and never marks held messages informed", async () => {
    const f = await setup(); configure(f);
    const first = notice(f);
    const brief = await createBrief(f.db, { kind: "morning", now: SH("2026-11-02T08:45:00"), write: fallback });
    expect(brief.delivery_status).toBe("queued");
    const queued = listPiNotificationIntents(f.db, { kind: "brief" })[0]!;
    expect(listHeldContactIntents(f.db)).toEqual([]);
    receipt(f, queued.sent_outbox_id, "unknown");
    expect(flushHeldContactIntents(f.db, { now: ON_DUTY }).held).toBe(0);
    receipt(f, queued.sent_outbox_id, "failed");
    reconcileContactDeliveries(f.db, ON_DUTY);
    expect(getBrief(f.db, brief.id)?.delivery_status).toBe("failed");
    expect(listHeldContactIntents(f.db).map(i => i.id)).toEqual([first.intent!.id]);
    const retried = await runBriefSchedulerOnce(f.db, { now: ON_DUTY, write: fallback });
    expect(retried.sent).toEqual(["morning"]);
    expect(listPiNotificationIntents(f.db, { kind: "brief" })).toHaveLength(2);
  });

  test("successful brief covers only its snapshot; later notices still flush", async () => {
    const f = await setup(); configure(f);
    const first = notice(f);
    await createBrief(f.db, { kind: "morning", now: SH("2026-11-02T08:45:00"), write: fallback });
    const brief = listPiNotificationIntents(f.db, { kind: "brief" })[0]!;
    const later = notice(f, "later", SH("2026-11-02T08:50:00"));
    receipt(f, brief.sent_outbox_id, "sent", "brief-receipt");
    expect(reconcileContactDeliveries(f.db, ON_DUTY)).toBe(1);
    expect(listHeldContactIntents(f.db).map(i => i.id)).toEqual([later.intent!.id]);
    expect(listPiNotificationIntents(f.db).find(i => i.id === first.intent!.id)?.state).toBe("sent");
    const flushed = flushHeldContactIntents(f.db, { now: ON_DUTY, morningBriefSentToday: () => true });
    expect(flushed.held).toBe(1);
    expect(listPiNotificationIntents(f.db, { kind: "pending_digest" })).toHaveLength(1);
  });

  test("switching the primary target does not forward held private messages to the new target", async () => {
    const f = await setup(); configure(f);
    notice(f);
    writeContactSettings(f.db, { channel: "feishu", chat_id: "new-owner" });
    const brief = await createBrief(f.db, { kind: "manual", now: ON_DUTY, write: fallback });
    expect(brief.body).not.toContain("消息 a");
    expect(flushHeldContactIntents(f.db, { now: ON_DUTY }).held).toBe(0);
    expect(listPiNotificationIntents(f.db, { kind: "pi_user_notice" })[0]).toMatchObject({ state: "aggregated", target_chat_id: CHAT });
  });

  test("target change during model generation does not send the old snapshot to a new recipient", async () => {
    const f = await setup(); configure(f); notice(f);
    const brief = await createBrief(f.db, { kind: "manual", now: ON_DUTY, write: async () => {
      writeContactSettings(f.db, { channel: "feishu", chat_id: "new-owner" });
      return "旧消息";
    } });
    expect(brief.delivery_status).toBe("target_changed");
    expect(f.db.sqlite.query("select id from sync_outbox").all()).toEqual([]);
  });

  test("a card claimed during brief generation is excluded before queueing and cannot reappear in the digest", async () => {
    const f = await setup(); configure(f);
    writeUserSchedule(f.db, { workdays: [0, 1, 2, 3, 4, 5, 6], work_start: "00:00", work_end: "23:59" });
    const proposal = f.inboxProposal({ summary: "只提醒一次" });
    const brief = await createBrief(f.db, { kind: "manual", now: ON_DUTY, write: async () => {
      routeNotification(f.db, {
        kind: "pi_action_pending", idempotencyKey: "card", notificationType: "card", summary: "卡片接管",
        content: "卡片接管", payload: { notification_subjects: [`proposal:${proposal.id}`] },
        routes: [{ channel: "telegram", chatID: CHAT }], now: ON_DUTY
      });
      return "#1 只提醒一次";
    } });
    expect(brief.body).not.toContain("只提醒一次");
    expect(brief.facts.pending).toEqual([]);
    expect(runPendingDigestOnce(f.db, { now: ON_DUTY }).status).toBe("skipped");
  });

  test("unbound targets receive notices without instructions to approve by text", async () => {
    const f = await setup();
    writeContactSettings(f.db, { channel: "telegram", chat_id: CHAT });
    f.inboxProposal({ summary: "待决定" });
    const brief = await createBrief(f.db, { kind: "manual", now: ON_DUTY, write: fallback });
    expect(brief.delivery_status).toBe("queued");
    expect(brief.body).toContain("网页");
    expect(brief.body).not.toContain("回复「批准");
  });

  test("an incomplete or truncated model body falls back before covering held messages", async () => {
    const f = await setup(); configure(f); notice(f);
    const brief = await createBrief(f.db, { kind: "manual", now: ON_DUTY, write: async () => "无关摘要".repeat(2500) + "消息 a" });
    expect(brief.generated_by).toBe("facts_only");
    expect(brief.body).toContain("消息 a");
    const queued = listPiNotificationIntents(f.db, { kind: "brief" })[0]!;
    expect(JSON.parse(queued.payload_json).covered_intent_ids).toHaveLength(1);
  });

  test("concurrent scheduled briefs reserve the same target and time slot only once", async () => {
    const f = await setup(); configure(f); notice(f);
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const first = createBrief(f.db, { kind: "morning", now: ON_DUTY, write: async () => { await barrier; return "消息 a"; } });
    const second = createBrief(f.db, { kind: "morning", now: ON_DUTY, write: fallback });
    await second;
    release();
    const a = await first;
    const b = await second;
    expect(a.id).toBe(b.id);
    expect(listPiNotificationIntents(f.db, { kind: "brief" })).toHaveLength(1);
    expect(f.db.sqlite.query("select id from sync_outbox").all()).toHaveLength(1);
  });

  test("a failed held flush retries while an unknown flush keeps its members reserved", async () => {
    const f = await setup(); configure(f); notice(f);
    flushHeldContactIntents(f.db, { now: ON_DUTY });
    const first = listPiNotificationIntents(f.db, { kind: "pending_digest" })[0]!;
    receipt(f, first.sent_outbox_id, "unknown");
    expect(flushHeldContactIntents(f.db, { now: ON_DUTY }).held).toBe(0);
    receipt(f, first.sent_outbox_id, "failed");
    expect(flushHeldContactIntents(f.db, { now: ON_DUTY }).held).toBe(1);
    expect(listPiNotificationIntents(f.db, { kind: "pending_digest" })).toHaveLength(2);
  });
});
