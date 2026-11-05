import { describe, expect, test } from "bun:test";
import { contactFixture, configure, CHAT, ON_DUTY, OFF_DUTY } from "../http/pi/piContact.testFixture.ts";
import { createPiAction } from "../db/repositories/pi.ts";
import { routeNotification } from "./unifiedNotificationPipeline.ts";
import { runAgentCommunicationGatewayOnce } from "./agentCommunicationGateway.ts";
import { runPendingDigestOnce } from "../pi/contact/pendingDigest.ts";
import { writeUserSchedule } from "../pi/contact/userSchedule.ts";
import { sendContactMessage } from "../pi/contact/contactDelivery.ts";
import { useProcessTimeZone } from "../testing/timeZone.ts";

// 用例按 Asia/Shanghai 写的作息与时刻；用户未选时区时默认随服务器时区。
useProcessTimeZone("Asia/Shanghai");

const setup = contactFixture("notification-merge-");
async function fixture() {
  const f = await setup();
  configure(f);
  createPiAction(f.db, { id: "pending-1", action_type: "mcp.tool.call", project_id: "demo-project", status: "pending", rationale: "需要确认" });
  f.db.sqlite.run("update pi_actions set created_at=? where id='pending-1'", [new Date(ON_DUTY.getTime() - 60_000).toISOString()]);
  return f;
}
function card(f: Awaited<ReturnType<typeof fixture>>, chatID = CHAT, now = ON_DUTY) {
  return routeNotification(f.db, {
    kind: "pi_action_pending", payload: { action_id: "pending-1" }, idempotencyKey: "card:pending-1", notificationType: "pending-card",
    content: "需要确认", summary: "需要确认", requiresUser: true, severity: "actionable", now,
    routes: [{ channel: "telegram", chatID }]
  })[0]!;
}
async function gateway(f: Awaited<ReturnType<typeof fixture>>) {
  return runAgentCommunicationGatewayOnce(f.db, { now: ON_DUTY, decide: async () => ({ decision: "send", message: "请确认这项操作", rationale: "需要用户决定" }) });
}
function sentCount(f: Awaited<ReturnType<typeof fixture>>) {
  return f.db.sqlite.query<{ n: number }, []>("select count(*) as n from sync_outbox").get()!.n;
}

describe("个人通知合并", () => {
  test("卡片先占用事项后，汇总不再发送同一目标；原项目会话保留", async () => {
    const f = await fixture();
    expect(card(f).queued).toBe(true);
    expect(runPendingDigestOnce(f.db, { now: ON_DUTY }).status).toBe("skipped");
    await gateway(f);
    expect(sentCount(f)).toBe(1);
  });
  test("汇总先占用事项后，卡片不能再次排队", async () => {
    const f = await fixture();
    expect(runPendingDigestOnce(f.db, { now: ON_DUTY }).items).toBe(1);
    expect(card(f).queued).toBe(false);
    await gateway(f);
    expect(sentCount(f)).toBe(1);
  });
  test("项目群与本人会话各有独立的通知责任", async () => {
    const f = await fixture();
    expect(card(f, "project-group").queued).toBe(true);
    runPendingDigestOnce(f.db, { now: ON_DUTY });
    await gateway(f);
    expect(sentCount(f)).toBe(2);
    expect(f.db.sqlite.query("select distinct target_chat_id from sync_outbox").all()).toHaveLength(2);
  });
  test("卡片投递明确失败后汇总可接管，unknown 不得重发", async () => {
    for (const status of ["failed", "unknown"]) {
      const f = await fixture();
      card(f); await gateway(f);
      f.db.sqlite.run("update sync_outbox set status=?,provider_request_ref=''", [status]);
      runPendingDigestOnce(f.db, { now: ON_DUTY });
      expect(sentCount(f)).toBe(status === "failed" ? 2 : 1);
    }
  });
  test("汇总失败可用原短号重试，重复调度不再排队", async () => {
    const f = await fixture();
    runPendingDigestOnce(f.db, { now: ON_DUTY });
    f.db.sqlite.run("update sync_outbox set status='failed',provider_request_ref=''");
    runPendingDigestOnce(f.db, { now: ON_DUTY });
    runPendingDigestOnce(f.db, { now: ON_DUTY });
    expect(sentCount(f)).toBe(2);
    expect(f.db.sqlite.query("select short_no from pi_contact_refs").all()).toEqual([{ short_no: 1 }]);
  });
  test("选中主会话的普通待决消息受作息约束，项目群保持即时通知", async () => {
    const f = await fixture();
    expect(card(f, CHAT, OFF_DUTY).reason).toBe("aggregated");
    const other = routeNotification(f.db, {
      kind: "pi_action_pending", payload: { action_id: "another" }, idempotencyKey: "card:another", notificationType: "pending-card",
      content: "确认", summary: "确认", requiresUser: true, severity: "actionable", now: OFF_DUTY,
      routes: [{ channel: "telegram", chatID: "project-group" }]
    })[0]!;
    expect(other.reason).toBe("agent_pending");
  });
  test("卡片和主动消息共用预算；普通聊天outbox不计入", async () => {
    const f = await fixture();
    configure(f, { daily_limit: 1 });
    card(f); await gateway(f);
    expect(sendContactMessage(f.db, { kind: "pi_user_notice", text: "消息", idempotencyKey: "notice", now: ON_DUTY }).status).toBe("capped");
    expect(sendContactMessage(f.db, { kind: "brief", text: "简报", idempotencyKey: "brief", bypassCap: true, now: ON_DUTY }).outboxID).toBeGreaterThan(0);
  });
  test("未绑定目标能接收，但汇总不会诱导用户发送审批命令", async () => {
    const f = await fixture();
    configure(f, { user_id: "" });
    runPendingDigestOnce(f.db, { now: ON_DUTY });
    const row = f.db.sqlite.query<{ content: string }, []>("select content from sync_outbox").get()!;
    expect(row.content).toContain("网页");
    expect(row.content).not.toContain("回复「批准");
  });
});
