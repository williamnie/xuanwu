import { describe, expect, test } from "bun:test";
import { createPiAction } from "../../db/repositories/pi.ts";
import { createPiNotificationIntent, getPiNotificationIntent } from "../../db/repositories/pi/notificationIntents.ts";
import { runAgentCommunicationGatewayOnce } from "../../notifications/agentCommunicationGateway.ts";
import { notificationPayload } from "../../notifications/notificationSubjects.ts";
import { routeNotification } from "../../notifications/unifiedNotificationPipeline.ts";
import { configure, contactFixture, CHAT, ON_DUTY, SH } from "../../http/pi/piContact.testFixture.ts";
import { sendContactMessage } from "./contactDelivery.ts";
import { runContactCycleOnce } from "./contactScheduler.ts";
import { resumeDeferredOwnerNotifications } from "./deferredOwnerNotifications.ts";
import { runPendingDigestOnce } from "./pendingDigest.ts";
import { writeContactSettings } from "./contactSettings.ts";
import { writeUserSchedule } from "./userSchedule.ts";
import { useProcessTimeZone } from "../../testing/timeZone.ts";

// 用例按 Asia/Shanghai 写的作息与时刻；用户未选时区时默认随服务器时区。
useProcessTimeZone("Asia/Shanghai");

const setup = contactFixture("deferred-owner-");
type Fixture = Awaited<ReturnType<typeof setup>>;
const NEXT_MIDNIGHT = SH("2026-11-03T00:00:00");
const NEXT_WORK = SH("2026-11-03T09:00:00");
const THIRD_WORK = SH("2026-11-04T09:00:00");
const noBriefs = { morning_brief: null, evening_brief: null };

function notice(f: Fixture, key: string, now = ON_DUTY) {
  return sendContactMessage(f.db, { kind: "pi_user_notice", text: key, idempotencyKey: key, now });
}
function rows(f: Fixture) {
  return f.db.sqlite.query<{ id: number; content: string; target_chat_id: string; approval_action_id: string }, []>(
    "select id,content,target_chat_id,approval_action_id from sync_outbox order by id"
  ).all();
}
async function gateway(f: Fixture, now = NEXT_WORK) {
  return runAgentCommunicationGatewayOnce(f.db, {
    now, decide: async () => ({ decision: "send", message: "请确认原来的操作", rationale: "仍待本人决定" })
  });
}
function legacyHeld(f: Fixture, input: { key: string; target?: string; channel?: string; error?: string; createdAt?: Date; payload?: Record<string, unknown> }) {
  const intent = createPiNotificationIntent(f.db, {
    kind: "pi_user_notice", idempotency_key: input.key, state: "aggregated", decision: "aggregate",
    error: input.error || "daily_cap_reached", target_channel: input.channel || "telegram", target_chat_id: input.target || CHAT,
    payload_json: { delivery_mode: "verbatim", content: input.key, ...input.payload }
  });
  f.db.sqlite.run("update pi_notification_intents set created_at=?,flush_after_at='' where id=?", [(input.createdAt || ON_DUTY).toISOString(), intent.id]);
  return getPiNotificationIntent(f.db, intent.id)!;
}

describe("deferred owner notification recovery", () => {
  test("disabled briefs reopen capped notices next local day, only at work and within the new daily budget", async () => {
    const f = await setup(); configure(f, { daily_limit: 1 }); writeUserSchedule(f.db, noBriefs);
    expect(notice(f, "first").status).toBe("queued");
    const a = notice(f, "capped-a"); const b = notice(f, "capped-b");
    expect([a.status, b.status]).toEqual(["capped", "capped"]);
    expect(a.intent?.flush_after_at).toBe(NEXT_MIDNIGHT.toISOString());
    expect(resumeDeferredOwnerNotifications(f.db, SH("2026-11-02T23:59:59"))).toBe(0);
    expect(resumeDeferredOwnerNotifications(f.db, NEXT_MIDNIGHT)).toBe(0);
    expect(resumeDeferredOwnerNotifications(f.db, SH("2026-11-03T08:59:59"))).toBe(0);
    const cycle = await runContactCycleOnce(f.db, { now: NEXT_WORK, write: async () => "" });
    expect(cycle.errors).toEqual([]);
    expect(rows(f)).toHaveLength(2);
    const resumed = [a.intent!, b.intent!].map(i => getPiNotificationIntent(f.db, i.id)!);
    expect(resumed.map(i => i.state).sort()).toEqual(["aggregated", "queued"]);
    expect(resumed.map(i => i.idempotency_key)).toEqual([a.intent!.idempotency_key, b.intent!.idempotency_key]);
    expect(resumeDeferredOwnerNotifications(f.db, NEXT_WORK)).toBe(0);
    await runContactCycleOnce(f.db, { now: SH("2026-11-03T10:00:00"), write: async () => "" });
    expect(rows(f)).toHaveLength(2);
    expect(resumeDeferredOwnerNotifications(f.db, THIRD_WORK)).toBe(1);
    expect(rows(f)).toHaveLength(3);
    expect(rows(f).every(row => row.target_chat_id === CHAT)).toBe(true);
  });

  test("resumed approval cards retain the action reference and remain exclusive with the pending digest", async () => {
    const f = await setup(); configure(f, { daily_limit: 1 }); writeUserSchedule(f.db, noBriefs); notice(f, "used-budget");
    createPiAction(f.db, { id: "deferred-action", action_type: "mcp.tool.call", status: "pending", project_id: "demo-project", rationale: "需要确认" });
    f.db.sqlite.run("update pi_actions set created_at=? where id='deferred-action'", [new Date(ON_DUTY.getTime() - 60_000).toISOString()]);
    const card = routeNotification(f.db, {
      kind: "pi_action_pending", payload: { action_id: "deferred-action" }, idempotencyKey: "deferred-card", notificationType: "pending-card",
      approvalActionID: "pi_action:deferred-action", content: "需要确认", summary: "需要确认", requiresUser: true, severity: "actionable", now: ON_DUTY,
      routes: [{ channel: "telegram", chatID: CHAT }]
    })[0]!;
    expect(card.reason).toBe("aggregated");
    expect(resumeDeferredOwnerNotifications(f.db, NEXT_WORK)).toBe(1);
    const resumed = getPiNotificationIntent(f.db, card.intent.id)!;
    expect(resumed.idempotency_key).toBe(card.intent.idempotency_key);
    expect(notificationPayload(resumed).agent_communication).toMatchObject({ approval_action_id: "pi_action:deferred-action" });
    expect(runPendingDigestOnce(f.db, { now: NEXT_WORK }).status).toBe("skipped");
    await gateway(f);
    expect(rows(f)).toHaveLength(2);
    expect(rows(f)[1]!.approval_action_id).toBe("pi_action:deferred-action");
    expect(resumeDeferredOwnerNotifications(f.db, NEXT_WORK)).toBe(0);
    expect(runPendingDigestOnce(f.db, { now: NEXT_WORK }).status).toBe("skipped");
  });

  test("a schedule with no workdays holds the first day and recovers once per following day within budget", async () => {
    const f = await setup(); configure(f, { daily_limit: 1 }); writeUserSchedule(f.db, { workdays: [], ...noBriefs });
    const a = notice(f, "no-shift-a"); const b = notice(f, "no-shift-b");
    expect([a.status, b.status]).toEqual(["held", "held"]);
    expect(resumeDeferredOwnerNotifications(f.db, SH("2026-11-02T23:59:59"))).toBe(0);
    expect(resumeDeferredOwnerNotifications(f.db, NEXT_MIDNIGHT)).toBe(1);
    expect(rows(f)).toHaveLength(1);
    expect(resumeDeferredOwnerNotifications(f.db, NEXT_WORK)).toBe(0);
    expect(resumeDeferredOwnerNotifications(f.db, THIRD_WORK)).toBe(1);
    expect(rows(f)).toHaveLength(2);
    expect(resumeDeferredOwnerNotifications(f.db, THIRD_WORK)).toBe(0);
  });

  test("the next-day boundary follows the owner timezone through spring and fall DST changes", async () => {
    for (const [start, before, after] of [
      ["2026-03-08T00:30:00-05:00", "2026-03-08T23:59:59-04:00", "2026-03-09T00:00:00-04:00"],
      ["2026-11-01T00:30:00-04:00", "2026-11-01T23:59:59-05:00", "2026-11-02T00:00:00-05:00"]
    ]) {
      const f = await setup(); configure(f); writeUserSchedule(f.db, { timezone: "America/New_York", workdays: [], ...noBriefs });
      const held = notice(f, `dst-${start}`, new Date(start!));
      expect(held.intent?.flush_after_at).toBe(new Date(after!).toISOString());
      expect(resumeDeferredOwnerNotifications(f.db, new Date(before!))).toBe(0);
      expect(resumeDeferredOwnerNotifications(f.db, new Date(after!))).toBe(1);
      expect(rows(f)).toHaveLength(1);
      expect(resumeDeferredOwnerNotifications(f.db, new Date(after!))).toBe(0);
    }
  });

  test("legacy capped rows without held metadata or resume time recover from their original created_at", async () => {
    const f = await setup(); configure(f); writeUserSchedule(f.db, noBriefs);
    const legacy = legacyHeld(f, { key: "legacy-cap" });
    expect(notificationPayload(legacy).owner_held_at).toBeUndefined();
    expect(resumeDeferredOwnerNotifications(f.db, ON_DUTY)).toBe(0);
    expect(resumeDeferredOwnerNotifications(f.db, NEXT_WORK)).toBe(1);
    expect(getPiNotificationIntent(f.db, legacy.id)).toMatchObject({ state: "queued", idempotency_key: legacy.idempotency_key, target_chat_id: CHAT });
    expect(rows(f)).toHaveLength(1);
  });

  test("an inflight or unknown summary keeps covered members reserved", async () => {
    for (const status of ["pending", "unknown"]) {
      const f = await setup(); configure(f); writeUserSchedule(f.db, { workdays: [], ...noBriefs });
      const member = notice(f, `covered-${status}`);
      const summary = sendContactMessage(f.db, {
        kind: "brief", text: "已经由汇总承接", idempotencyKey: `summary-${status}`, now: ON_DUTY,
        payload: { covered_intent_ids: [member.intent!.id] }
      });
      f.db.sqlite.run("update sync_outbox set status=? where id=?", [status, summary.outboxID]);
      expect(resumeDeferredOwnerNotifications(f.db, NEXT_WORK)).toBe(0);
      expect(resumeDeferredOwnerNotifications(f.db, THIRD_WORK)).toBe(0);
      expect(rows(f)).toHaveLength(1);
      expect(getPiNotificationIntent(f.db, member.intent!.id)?.state).toBe("aggregated");
    }
  });

  test("when both a summary and its member are held only the summary resumes", async () => {
    const f = await setup(); configure(f); writeUserSchedule(f.db, { workdays: [], ...noBriefs });
    const member = notice(f, "held-member");
    const summary = sendContactMessage(f.db, {
      kind: "pending_digest", text: "汇总：held-member", idempotencyKey: "held-summary", now: ON_DUTY,
      payload: { covered_intent_ids: [member.intent!.id] }
    });
    expect(summary.status).toBe("held");
    expect(resumeDeferredOwnerNotifications(f.db, NEXT_WORK)).toBe(1);
    expect(rows(f).map(row => row.content)).toEqual(["汇总：held-member"]);
    expect(getPiNotificationIntent(f.db, member.intent!.id)?.state).toBe("aggregated");
    expect(resumeDeferredOwnerNotifications(f.db, NEXT_WORK)).toBe(0);
  });

  test("no selected owner and notifications for another project target are left unchanged", async () => {
    const f = await setup(); writeUserSchedule(f.db, noBriefs);
    const unselected = legacyHeld(f, { key: "unselected" });
    expect(resumeDeferredOwnerNotifications(f.db, NEXT_WORK)).toBe(0);
    expect(getPiNotificationIntent(f.db, unselected.id)).toEqual(unselected);
    configure(f);
    const project = legacyHeld(f, { key: "project-target", target: "project-group" });
    const otherChannel = legacyHeld(f, { key: "other-platform", channel: "feishu", target: CHAT });
    expect(resumeDeferredOwnerNotifications(f.db, NEXT_WORK)).toBe(1);
    expect(getPiNotificationIntent(f.db, project.id)).toEqual(project);
    expect(getPiNotificationIntent(f.db, otherChannel.id)).toEqual(otherChannel);
    expect(rows(f).map(row => row.target_chat_id)).toEqual([CHAT]);
  });

  test("with a runnable brief capped messages keep their existing brief-only responsibility", async () => {
    const f = await setup(); configure(f, { daily_limit: 1 }); notice(f, "budget");
    const cap = notice(f, "brief-owned");
    expect(cap.intent).toMatchObject({ state: "aggregated", error: "daily_cap_reached", flush_after_at: "" });
    expect(resumeDeferredOwnerNotifications(f.db, NEXT_WORK)).toBe(0);
    expect(getPiNotificationIntent(f.db, cap.intent!.id)).toEqual(cap.intent);
    expect(rows(f)).toHaveLength(1);
  });

  test("turning off previously enabled briefs opens the next-day exit for old capped intents", async () => {
    const f = await setup(); configure(f, { daily_limit: 1 }); notice(f, "budget");
    const cap = notice(f, "brief-now-disabled");
    expect(resumeDeferredOwnerNotifications(f.db, NEXT_WORK)).toBe(0);
    writeUserSchedule(f.db, noBriefs);
    expect(resumeDeferredOwnerNotifications(f.db, NEXT_WORK)).toBe(1);
    expect(getPiNotificationIntent(f.db, cap.intent!.id)).toMatchObject({ state: "queued", idempotency_key: cap.intent!.idempotency_key });
    expect(rows(f)).toHaveLength(2);
    expect(resumeDeferredOwnerNotifications(f.db, NEXT_WORK)).toBe(0);
    writeContactSettings(f.db, { channel: "" });
    expect(resumeDeferredOwnerNotifications(f.db, THIRD_WORK)).toBe(0);
  });
});
