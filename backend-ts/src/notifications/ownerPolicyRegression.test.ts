import { describe, expect, test } from "bun:test";
import { listSyncOutbox } from "../db/repositories/imReplyOutbox.ts";
import { createPiNotificationIntent, getPiNotificationIntent, listPiNotificationIntents } from "../db/repositories/pi/notificationIntents.ts";
import { upsertProjectPiPolicy } from "../db/repositories/pi/projectPolicies.ts";
import { CHAT, configure, contactFixture, OFF_DUTY, ON_DUTY } from "../http/pi/piContact.testFixture.ts";
import { sendContactMessage } from "../pi/contact/contactDelivery.ts";
import { runPendingDigestOnce } from "../pi/contact/pendingDigest.ts";
import { writeUserSchedule } from "../pi/contact/userSchedule.ts";
import { runAgentCommunicationGatewayOnce } from "./agentCommunicationGateway.ts";
import type { AgentCommunicationDecision } from "./agentCommunicationGateway.model.ts";
import { queueDailyNotificationDigests } from "./dailyDigest.ts";
import { ownerNotificationCount } from "./ownerNotificationPolicy.ts";
import { routeNotification, type NotificationRoute } from "./unifiedNotificationPipeline.ts";
import type { UnifiedNotificationInput } from "./unifiedNotificationPipeline.model.ts";
import { useProcessTimeZone } from "../testing/timeZone.ts";

// 用例按 Asia/Shanghai 写的作息与时刻；用户未选时区时默认随服务器时区。
useProcessTimeZone("Asia/Shanghai");

const setup = contactFixture("xuanwu-owner-policy-regression-");
const send = async (): Promise<AgentCommunicationDecision> => ({ decision: "send", message: "任务状态已更新。", rationale: "有新的结果需要告知" });

function notification(id: string, routes: NotificationRoute[], patch: Partial<UnifiedNotificationInput> = {}): UnifiedNotificationInput {
  return {
    content: "任务状态已更新。", summary: "任务状态已更新", idempotencyKey: id,
    notificationID: id, notificationType: "owner_policy_regression", kind: "issue_done",
    routes, now: ON_DUTY, ...patch
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe("owner notification regression", () => {
  test("one event reaches two chats on the same channel, while replay stays deduplicated", async () => {
    const f = await setup();
    const first = notification("same-channel", [{ channel: "telegram", chatID: "project-room" }]);
    routeNotification(f.db, first);
    await runAgentCommunicationGatewayOnce(f.db, { decide: send, now: ON_DUTY });
    const second = notification("same-channel", [{ channel: "telegram", chatID: "owner-dm" }]);
    expect(routeNotification(f.db, second)[0]!.queued).toBe(true);
    await runAgentCommunicationGatewayOnce(f.db, { decide: send, now: ON_DUTY });
    expect(new Set(listSyncOutbox(f.db).map(row => row.target_chat_id))).toEqual(new Set(["project-room", "owner-dm"]));
    expect(routeNotification(f.db, first)[0]!.reason).toBe("duplicate");
    expect(routeNotification(f.db, second)[0]!.reason).toBe("duplicate");
    await runAgentCommunicationGatewayOnce(f.db, { decide: send, now: ON_DUTY });
    expect(listSyncOutbox(f.db)).toHaveLength(2);
  });

  test("subject ownership never merges two thread-only destinations", async () => {
    const f = await setup();
    const input = notification("thread-targets", [
      { channel: "feishu", threadID: "thread-project" },
      { channel: "feishu", threadID: "thread-owner" }
    ], { payload: { notification_subjects: ["pi_action:shared-subject"] } });
    const routed = routeNotification(f.db, input);
    expect(routed.map(result => result.queued)).toEqual([true, true]);
    expect(new Set(routed.map(result => result.intent.id)).size).toBe(2);
    // 底层旧 outbox 要求 chat 或 message；本用例只验证路由层允许的 thread-only 责任隔离。
    expect(routeNotification(f.db, input).map(result => result.reason)).toEqual(["duplicate", "duplicate"]);
  });

  test("message-only notifications retain both destinations after the first has queued", async () => {
    const f = await setup();
    for (const messageID of ["message-project", "message-owner"]) {
      const routed = routeNotification(f.db, notification("message-targets", [{ channel: "feishu", messageID }], {
        projectID: "demo-project",
        payload: { notification_subjects: ["pi_action:message-subject"] }
      }));
      expect(routed[0]!.queued).toBe(true);
      await runAgentCommunicationGatewayOnce(f.db, { decide: send, now: ON_DUTY });
      expect(getPiNotificationIntent(f.db, routed[0]!.intent.id)!.error).toBe("");
    }
    expect(new Set(listSyncOutbox(f.db).map(row => row.target_message_id))).toEqual(new Set(["message-project", "message-owner"]));
  });

  test("turning off the owner off-duty notice hold really allows ordinary notices", async () => {
    const f = await setup();
    configure(f);
    writeUserSchedule(f.db, { off_duty: { hold_notices: false, hold_pending_digest: true } });
    const routed = routeNotification(f.db, notification("hold-disabled", [{ channel: "telegram", chatID: CHAT }], { now: OFF_DUTY }));
    expect(routed[0]!.reason).toBe("agent_pending");
    await runAgentCommunicationGatewayOnce(f.db, { decide: send, now: OFF_DUTY });
    expect(listSyncOutbox(f.db)).toHaveLength(1);
  });

  test.each(["suppress", "throw"] as const)("a late concurrent %s cannot overwrite an already queued gateway result", async lateDecision => {
    const f = await setup();
    const routed = routeNotification(f.db, notification(`concurrent-${lateDecision}`, [{ channel: "telegram", chatID: CHAT }]));
    const started = deferred<void>();
    const release = deferred<void>();
    const late = runAgentCommunicationGatewayOnce(f.db, {
      now: ON_DUTY,
      decide: async () => {
        started.resolve();
        await release.promise;
        if (lateDecision === "throw") throw new Error("late model failure");
        return { decision: "suppress", message: "", rationale: "late stale decision" };
      }
    });
    await started.promise;
    await runAgentCommunicationGatewayOnce(f.db, { decide: send, now: ON_DUTY });
    const afterSend = getPiNotificationIntent(f.db, routed[0]!.intent.id)!;
    expect(afterSend.sent_outbox_id).toBeGreaterThan(0);
    release.resolve();
    await late;
    const final = getPiNotificationIntent(f.db, routed[0]!.intent.id)!;
    expect(final.state).toBe(afterSend.state);
    expect(final.decision).toBe(afterSend.decision);
    expect(final.error).toBe(afterSend.error);
    expect(final.sent_outbox_id).toBe(afterSend.sent_outbox_id);
    expect(listSyncOutbox(f.db)).toHaveLength(1);
  });

  test("an in-flight ordinary contact notice reserves the final slot before a gateway producer commits", async () => {
    const f = await setup();
    configure(f, { daily_limit: 1 });
    const routed = routeNotification(f.db, notification("budget-gateway", [{ channel: "telegram", chatID: CHAT }]));
    const started = deferred<void>();
    const release = deferred<void>();
    const gateway = runAgentCommunicationGatewayOnce(f.db, {
      now: ON_DUTY,
      decide: async () => { started.resolve(); await release.promise; return send(); }
    });
    await started.promise;
    const direct = sendContactMessage(f.db, {
      kind: "pi_user_notice", text: "另一项普通通知", idempotencyKey: "budget-contact", now: ON_DUTY
    });
    expect(direct.outboxID).toBeGreaterThan(0);
    expect(listSyncOutbox(f.db)[0]!.status).toBe("pending");
    expect(ownerNotificationCount(f.db, ON_DUTY)).toBe(1);
    release.resolve();
    await gateway;
    expect(listSyncOutbox(f.db)).toHaveLength(1);
    expect(getPiNotificationIntent(f.db, routed[0]!.intent.id)).toMatchObject({ state: "aggregated", error: "daily_cap_reached" });
  });

  test("daily digest takeover keeps the member subject claimed while the model is pending", async () => {
    const f = await setup();
    configure(f);
    writeUserSchedule(f.db, { briefs: { replace_daily_digest: false } });
    upsertProjectPiPolicy(f.db, { project_id: "demo-project", timezone: "Asia/Shanghai" });
    const proposal = f.inboxProposal();
    const priorDay = new Date(ON_DUTY.getTime() - 86_400_000).toISOString();
    f.db.sqlite.run("update pi_action_proposals set created_at=? where id=?", [priorDay, proposal.id]);
    const intent = createPiNotificationIntent(f.db, {
      idempotency_key: "daily-takeover-member", kind: "pi_action_pending", decision: "aggregate", state: "aggregated",
      project_id: "demo-project", target_channel: "telegram", target_chat_id: CHAT,
      summary: "需要用户确认", payload_json: { notification_subjects: [`proposal:${proposal.id}`] }
    });
    f.db.sqlite.run("update pi_notification_intents set created_at=? where id=?", [priorDay, intent.id]);
    expect(queueDailyNotificationDigests(f.db, { now: ON_DUTY }).queued).toBe(1);
    expect(getPiNotificationIntent(f.db, intent.id)!.state).toBe("agent_covered");
    expect(listPiNotificationIntents(f.db, { kind: "daily_digest" })[0]!.state).toBe("agent_pending");
    expect(runPendingDigestOnce(f.db, { now: ON_DUTY })).toEqual({ status: "skipped", items: 0 });
    expect(listSyncOutbox(f.db)).toHaveLength(0);
    await runAgentCommunicationGatewayOnce(f.db, { decide: send, now: ON_DUTY });
    expect(listSyncOutbox(f.db)).toHaveLength(1);
    expect(runPendingDigestOnce(f.db, { now: ON_DUTY }).status).toBe("skipped");
  });
});
