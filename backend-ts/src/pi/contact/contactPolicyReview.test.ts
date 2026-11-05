import { describe, expect, spyOn, test } from "bun:test";
import { configure, contactFixture, ON_DUTY, OFF_DUTY, CHAT, SH } from "../../http/pi/piContact.testFixture.ts";
import { createPiNotificationIntent, getPiNotificationIntent } from "../../db/repositories/pi/notificationIntents.ts";
import { queueDailyNotificationDigests } from "../../notifications/dailyDigest.ts";
import { ownerNotificationHold } from "../../notifications/ownerNotificationPolicy.ts";
import { routeNotification } from "../../notifications/unifiedNotificationPipeline.ts";
import { isMissedIntent } from "../guardian/guardianMissedIntentQueries.ts";
import { runContactCycleOnce } from "./contactScheduler.ts";
import { flushHeldContactIntents, sendContactMessage } from "./contactDelivery.ts";
import { writeUserSchedule } from "./userSchedule.ts";
import { useProcessTimeZone } from "../../testing/timeZone.ts";

// 用例按 Asia/Shanghai 写的作息与时刻；用户未选时区时默认随服务器时区。
useProcessTimeZone("Asia/Shanghai");

const setup = contactFixture("contact-policy-review-");
function ordinary(f: Awaited<ReturnType<typeof setup>>, id: string, now: Date) {
  return routeNotification(f.db, { kind: "issue_done", content: "工作已完成", summary: "工作已完成", notificationType: "issue_done",
    idempotencyKey: id, now, routes: [{ channel: "telegram", chatID: CHAT }] })[0]!;
}

describe("contact review policy boundaries", () => {
  test("receipt sync failure is logged and does not skip the pending digest phase", async () => {
    const f = await setup(); configure(f);
    writeUserSchedule(f.db, { morning_brief: null, evening_brief: null });
    f.inboxProposal();
    f.db.sqlite.run("update pi_action_proposals set created_at=?", [new Date(ON_DUTY.getTime() - 60_000).toISOString()]);
    let failNextReceipt = true;
    const sqlite = new Proxy(f.db.sqlite, { get(target, property) {
      const value = Reflect.get(target, property, target);
      if (property === "query") return (...args: unknown[]) => {
        if (failNextReceipt && String(args[0]).includes("with deliveries")) {
          failNextReceipt = false;
          throw new Error("receipt-query-failed");
        }
        return Reflect.apply(value, target, args);
      };
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const db = { ...f.db, sqlite };
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const result = await runContactCycleOnce(db, { now: ON_DUTY, write: async () => "" });
      expect(result.errors).toEqual(["receipts: receipt-query-failed"]);
      expect(result.pending_digest).toBe("queued");
      expect(warn).toHaveBeenCalledWith("[contact] receipts: receipt-query-failed");
    } finally { warn.mockRestore(); }
  });

  test("capped notices wait for a brief, even after the next shift and with a legacy resume timestamp", async () => {
    const f = await setup(); configure(f, { daily_limit: 1 });
    writeUserSchedule(f.db, { morning_brief: "08:45", evening_brief: null, briefs: { replace_daily_digest: false } });
    sendContactMessage(f.db, { kind: "pi_user_notice", text: "first", idempotencyKey: "first", now: ON_DUTY });
    const capped = sendContactMessage(f.db, { kind: "pi_user_notice", text: "second", idempotencyKey: "second", now: ON_DUTY });
    const project = ordinary(f, "project", ON_DUTY);
    expect(capped.intent).toMatchObject({ error: "daily_cap_reached", flush_after_at: "" });
    expect(project.intent).toMatchObject({ error: "daily_cap_reached", flush_after_at: "" });
    // 兼容前版留下的下一班时间；即使过了该时间也不能提前消费简报责任。
    f.db.sqlite.run("update pi_notification_intents set flush_after_at=?,created_at=? where error='daily_cap_reached'", [ON_DUTY.toISOString(), ON_DUTY.toISOString()]);
    const nextDay = SH("2026-11-03T10:00:00");
    expect(sendContactMessage(f.db, { kind: "pi_user_notice", text: "second", idempotencyKey: "second", now: nextDay }).status).toBe("capped");
    expect(flushHeldContactIntents(f.db, { now: nextDay }).held).toBe(0);
    expect(queueDailyNotificationDigests(f.db, { now: nextDay }).queued).toBe(0);
    expect(getPiNotificationIntent(f.db, capped.intent!.id)?.state).toBe("aggregated");
    expect(getPiNotificationIntent(f.db, project.intent.id)?.state).toBe("aggregated");
  });

  test("no workdays waits for next local day and does not enter the separate daily digest", async () => {
    const f = await setup(); configure(f);
    writeUserSchedule(f.db, { workdays: [], morning_brief: null, evening_brief: null, briefs: { replace_daily_digest: false } });
    const routed = ordinary(f, "no-shift", ON_DUTY);
    expect(routed.intent).toMatchObject({ state: "aggregated", error: "off_duty", flush_after_at: SH("2026-11-03T00:00:00").toISOString() });
    f.db.sqlite.run("update pi_notification_intents set created_at=?", [OFF_DUTY.toISOString()]);
    expect(queueDailyNotificationDigests(f.db, { now: SH("2026-11-04T18:00:00") }).queued).toBe(0);
    expect(flushHeldContactIntents(f.db, { now: SH("2026-11-04T18:00:00") }).held).toBe(0);
  });

  test("daily cap wins over off-duty so the same message cannot be relabeled for shift flushing", async () => {
    const f = await setup(); configure(f, { daily_limit: 1 });
    sendContactMessage(f.db, { kind: "pi_user_notice", text: "first", idempotencyKey: "first", now: ON_DUTY });
    expect(ownerNotificationHold(f.db, { kind: "pi_user_notice", channel: "telegram", chatID: CHAT, now: SH("2026-11-02T22:00:00") }))
      .toEqual({ reason: "daily_cap_reached", until: "" });
  });

  test("Guardian ignores intentional owner holds but retains real failed and overdue notifications", async () => {
    const f = await setup();
    const window = { alertIDs: [], alertTypes: [], components: [], keyEndAt: "", projectID: "", startAt: "2020-01-01T00:00:00Z", endAt: "2099-01-01T00:00:00Z" };
    for (const [state, error, missed] of [
      ["aggregated", "daily_cap_reached", false], ["aggregated", "off_duty", false],
      ["failed", "network_failure", true], ["ready", "", true], ["aggregated", "", true]
    ] as const) {
      const intent = createPiNotificationIntent(f.db, { kind: "pi_action_pending", idempotency_key: `${state}:${error}`, state, error,
        decision: "aggregate", flush_after_at: ON_DUTY.toISOString() });
      expect(isMissedIntent(intent, window)).toBe(missed);
    }
  });
});
