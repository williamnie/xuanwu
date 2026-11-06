import { describe, expect, test } from "bun:test";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { createPiNotificationIntent, listPiNotificationIntents } from "../../db/repositories/pi/notificationIntents.ts";
import { runAgentCommunicationGatewayOnce } from "../../notifications/agentCommunicationGateway.ts";
import { quietResumeAt } from "../../notifications/unifiedNotificationPipeline.presentation.ts";
import { routeNotification } from "../../notifications/unifiedNotificationPipeline.ts";
import { createBrief } from "../../pi/briefs/briefs.ts";
import { CAP_NOTICE, flushHeldContactIntents, reconcileContactDeliveries, sendContactMessage } from "../../pi/contact/contactDelivery.ts";
import { assignContactRef } from "../../pi/contact/contactRefs.ts";
import { runPendingDigestOnce } from "../../pi/contact/pendingDigest.ts";
import { writeUserSchedule } from "../../pi/contact/userSchedule.ts";
import { CHAT, configure, contactFixture, NEXT_START, OFF_DUTY, ON_DUTY, outbox, SH } from "./piContact.testFixture.ts";
import { useProcessTimeZone } from "../../testing/timeZone.ts";

// 这些用例按 Asia/Shanghai 写的作息与时刻；用户未选时区时默认随服务器时区。
useProcessTimeZone("Asia/Shanghai");

// TD-6 联系我投递（verbatim、每日上限）、值守与待决汇总。全部为构造数据。
const setup = contactFixture("xuanwu-contact-");

describe("verbatim delivery (3.5)", () => {
  test("contact messages reach the outbox exactly as written", async () => {
    const f = await setup();
    configure(f);
    const text = "有 2 件事等你决定：\n\n#12 建提醒：交周报\n\n#13 代回复：好的\n\n回复「批准 编号」「驳回 编号」，或「批准 编号 以后自动」。";
    const result = sendContactMessage(f.db, { kind: "pending_digest", text, idempotencyKey: "verbatim-1", now: ON_DUTY });
    expect(result.status).toBe("queued");
    expect(outbox(f)).toEqual([{ id: result.outboxID, content: text, target_chat_id: CHAT }]);
    expect(JSON.parse(result.intent!.payload_json)).toMatchObject({ delivery_mode: "verbatim", content: text });
  });

  test("the notification Agent gateway passes verbatim intents through without deciding or rewriting", async () => {
    const f = await setup();
    const text = "#7 建提醒：交周报\n回复「批准 7」即可。";
    createPiNotificationIntent(f.db, {
      idempotency_key: "verbatim-gateway", kind: "pi_user_notice", state: "agent_pending", decision: "send_now",
      target_channel: "telegram", target_chat_id: CHAT, summary: "notice",
      payload_json: { delivery_mode: "verbatim", content: text, agent_communication: { content_seed: "改写过的版本" } }
    });
    let decided = 0;
    const result = await runAgentCommunicationGatewayOnce(f.db, {
      decide: async () => { decided++; return { decision: "send", message: "Agent 改写", rationale: "x" }; },
      now: ON_DUTY
    });
    expect(decided).toBe(0);
    expect(result.queued).toBe(1);
    expect(outbox(f).map((row) => row.content)).toEqual([text]);
  });

  test("without a contact channel nothing is sent", async () => {
    const f = await setup();
    expect(sendContactMessage(f.db, { kind: "pi_user_notice", text: "hi", idempotencyKey: "none", now: ON_DUTY }).status).toBe("not_configured");
    expect(outbox(f)).toEqual([]);
  });
});

describe("daily limit (3.5)", () => {
  test("the last allowed message says so, later ones wait for the brief, briefs still go out", async () => {
    const f = await setup();
    configure(f, { daily_limit: 3 });
    const statuses = [1, 2, 3, 4].map((n) =>
      sendContactMessage(f.db, { kind: "pi_user_notice", text: `第 ${n} 条`, idempotencyKey: `cap-${n}`, now: ON_DUTY }).status);
    expect(statuses).toEqual(["queued", "queued", "queued", "capped"]);
    const contents = outbox(f).map((row) => row.content);
    expect(contents[2]).toBe(`第 3 条\n\n${CAP_NOTICE}`);
    expect(contents).toHaveLength(3);
    const capped = listPiNotificationIntents(f.db, { state: "aggregated" });
    expect(capped.map((intent) => [intent.kind, intent.error])).toEqual([["pi_user_notice", "daily_cap_reached"]]);
    const brief = await createBrief(f.db, { kind: "manual", now: ON_DUTY, write: async () => { throw new Error("no model"); } });
    expect(brief.delivery_status).toBe("queued");
    expect(brief.body).toContain("第 4 条");
    // 入队不算告知，只有提供方确认后才结算简报实际包含的成员。
    expect(listPiNotificationIntents(f.db, { state: "aggregated" })).toHaveLength(1);
    f.db.sqlite.run("update sync_outbox set status='sent',provider_request_ref='receipt'");
    reconcileContactDeliveries(f.db, ON_DUTY);
    expect(listPiNotificationIntents(f.db, { state: "aggregated" })).toEqual([]);
  });
});

describe("off duty (4.3)", () => {
  test("non-urgent notices and digests are held until the next work start; urgent goes now", async () => {
    const f = await setup();
    configure(f);
    const held = sendContactMessage(f.db, { kind: "pi_user_notice", text: "部署好了", idempotencyKey: "held-1", now: OFF_DUTY });
    expect(held.status).toBe("held");
    expect(held.intent).toMatchObject({ decision: "aggregate", state: "aggregated", flush_after_at: NEXT_START });
    const urgent = sendContactMessage(f.db, { kind: "pi_user_notice", text: "紧急：线上挂了", urgent: true, idempotencyKey: "urgent-1", now: OFF_DUTY });
    expect(urgent.status).toBe("queued");
    const brief = sendContactMessage(f.db, { kind: "brief", text: "晚报", bypassHold: true, bypassCap: true, idempotencyKey: "brief-x", now: OFF_DUTY });
    expect(brief.status).toBe("queued");
    expect(outbox(f).map((row) => row.content)).toEqual(["紧急：线上挂了", "晚报"]);
  });

  test("at work start without a morning brief, one summary of what was held is sent", async () => {
    const f = await setup();
    configure(f);
    sendContactMessage(f.db, { kind: "pi_user_notice", text: "部署好了", idempotencyKey: "held-2", now: OFF_DUTY });
    expect(flushHeldContactIntents(f.db, { now: SH("2026-11-02T08:59:00") }).held).toBe(0); // 还没上班
    const result = flushHeldContactIntents(f.db, { now: SH("2026-11-02T09:05:00"), morningBriefSentToday: () => false });
    expect(result).toEqual({ held: 1, informed: 0, sent: false });
    expect(outbox(f).at(-1)!.content).toBe("下班期间攒下的：\n\n下班期间 Pi 找过你 1 次：\n- 部署好了");
    expect(listPiNotificationIntents(f.db, { kind: "pi_user_notice" })[0]!.state).toBe("aggregated");
    f.db.sqlite.run("update sync_outbox set status='sent',provider_request_ref='receipt'");
    expect(reconcileContactDeliveries(f.db, ON_DUTY)).toBe(1);
    expect(listPiNotificationIntents(f.db, { kind: "pi_user_notice" })[0]!.state).toBe("sent");
  });

  test("a morning-brief boolean cannot swallow held items outside its delivered snapshot", async () => {
    const f = await setup();
    configure(f);
    sendContactMessage(f.db, { kind: "pi_user_notice", text: "部署好了", idempotencyKey: "held-3", now: OFF_DUTY });
    const result = flushHeldContactIntents(f.db, { now: SH("2026-11-02T09:05:00"), morningBriefSentToday: () => true });
    expect(result).toEqual({ held: 1, informed: 0, sent: false });
    expect(outbox(f)).toHaveLength(1);
  });

  test("quietResumeAt adds the user schedule only for the contact route, and routed notices aggregate", async () => {
    const f = await setup();
    configure(f);
    expect(quietResumeAt(f.db, "", OFF_DUTY, { contactRoute: true })).toBe(NEXT_START);
    expect(quietResumeAt(f.db, "", OFF_DUTY, { contactRoute: false })).toBe("");
    expect(quietResumeAt(f.db, "", ON_DUTY, { contactRoute: true })).toBe("");
    const [routed] = routeNotification(f.db, {
      content: "构建完成", idempotencyKey: "lifecycle-1", kind: "issue_lifecycle", notificationType: "issue_lifecycle",
      now: OFF_DUTY, routes: [{ channel: "telegram", chatID: CHAT }], summary: "构建完成"
    });
    expect(routed).toMatchObject({ queued: false, reason: "aggregated" });
    expect(routed!.intent.flush_after_at).toBe(NEXT_START);
    const [elsewhere] = routeNotification(f.db, {
      content: "构建完成", idempotencyKey: "lifecycle-2", kind: "issue_lifecycle", notificationType: "issue_lifecycle",
      now: OFF_DUTY, routes: [{ channel: "telegram", chatID: "some-other-chat" }], summary: "构建完成"
    });
    expect(elsewhere!.reason).not.toBe("aggregated");
  });
});

describe("pending digest and short numbers (3.2, 3.4)", () => {
  test("debounced 30 seconds, numbered, sent once", async () => {
    const f = await setup();
    configure(f);
    writeUserSchedule(f.db, { workdays: [0, 1, 2, 3, 4, 5, 6], work_start: "00:00", work_end: "23:59" });
    const proposal = f.inboxProposal({ summary: "交周报提醒" });
    const createdAt = Date.parse(getActionProposal(f.db, proposal.id)!.created_at);
    expect(runPendingDigestOnce(f.db, { now: new Date(createdAt + 10_000) }).status).toBe("debounced");
    expect(runPendingDigestOnce(f.db, { now: new Date(createdAt + 31_000) })).toEqual({ status: "queued", items: 1 });
    expect(outbox(f).map((row) => row.content)).toEqual([
      "有 1 件事等你决定：\n\n#1 建提醒：交周报提醒\n\n回复「批准 编号」「驳回 编号」「已处理 编号」，或「批准 编号 以后自动」。"
    ]);
    expect(runPendingDigestOnce(f.db, { now: new Date(createdAt + 60_000) }).status).toBe("skipped");
  });

  test("short numbers cycle and skip numbers still valid", async () => {
    const f = await setup();
    const now = ON_DUTY;
    expect(assignContactRef(f.db, "proposal:a", now).short_no).toBe(1);
    expect(assignContactRef(f.db, "proposal:b", now).short_no).toBe(2);
    expect(assignContactRef(f.db, "proposal:a", now).short_no).toBe(1); // 同一事项复用
    f.db.sqlite.run("update pi_contact_refs set created_at=? where short_no=2", ["2026-01-01T00:00:00.000Z"]);
    f.db.sqlite.run("insert into pi_contact_refs (short_no, action_id, created_at, expires_at) values (999, 'proposal:z', ?, ?)",
      [new Date(now.getTime() + 1).toISOString(), new Date(now.getTime() + 86_400_000).toISOString()]);
    // 最近分配的是 999，下一个回到 1；1、2 仍有效，跳到 3
    expect(assignContactRef(f.db, "proposal:c", now).short_no).toBe(3);
  });
});
