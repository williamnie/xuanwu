import { describe, expect, test } from "bun:test";
import { getAutomation, listAutomationRuns } from "../../db/repositories/automations.ts";
import { listAttentionInboxItems } from "../../db/repositories/intakeRuns.ts";
import { getReminderByAutomation } from "../../db/repositories/pi/reminders.ts";
import { createPendingPiAction } from "../../pi/actions/actionEngine.ts";
import { REMINDER_DUE_INTENT, REMINDER_NOTIFY_WORKFLOW_REF } from "../../pi/reminders/reminderDelivery.ts";
import { runDueAutomations } from "../../runner/automationScheduler.ts";
import { createNativeAutomationExecutor } from "../../runner/automationRuntime.ts";
import { runInboxProposalAutonomy } from "./piInboxAutonomyExecution.ts";
import { autonomyFixture, MANAGED, type AutonomyFixture } from "./piInboxAutonomy.testFixture.ts";
import { writeContactSettings } from "../../pi/contact/contactSettings.ts";
import { createDeviceToken } from "../app/deviceTokens.ts";
import { setAppPushActive } from "../../app/appPushRecipients.ts";

// ADR-XW-0098 2.6：提醒到期只触达用户，不建 Issue、不启动 Run；未绑定项目的会话也能建提醒。全部为构造数据。
const setup = autonomyFixture("xuanwu-reminders-");

type AutomationID = `automation:${string}`;

async function approveReminder(f: AutonomyFixture, dueAt: string, payload: Record<string, unknown> = {}) {
  const proposal = f.inboxProposal({
    payload: { source: "demo-im", inbox_chat_id: f.chats["chat-a"], title: "交周报", summary: "明早九点交周报", due_at: dueAt, ...payload }
  });
  const approved = await f.call(`/api/pi/action-proposals/${proposal.id}/approve`, { method: "POST", json: {} });
  expect(approved.status).toBe(200);
  const execution = approved.body.executions[0];
  expect(execution).toMatchObject({ execution_status: "completed" });
  return execution.result.automation_id as AutomationID;
}

function appPhone(f: AutonomyFixture) {
  const device = createDeviceToken(f.db, "phone");
  f.db.sqlite.run("update app_devices set push_token='fake' where id=?", [device.device.id]);
  setAppPushActive(f.db, true);
}

function appMessages(f: AutonomyFixture) {
  return f.db.sqlite.query<{ role: string; text: string }, []>("select role, text from app_messages order by created_at").all();
}

async function approveNoEvidenceReminder(f: AutonomyFixture): Promise<AutomationID> {
  const created = createPendingPiAction(f.db, { source: "pi_tool" }, {
    actionType: "reminder.create", payload: { title: "喝水", due_at: "2026-11-02T01:00:00.000Z" },
    riskOverride: { requiresConfirmation: false, riskLevel: "low" }
  }) as { action_id: string };
  const { executeApprovedPiAction } = await import("./piActionDecision.ts");
  const action = await executeApprovedPiAction({ database: f.db }, created.action_id);
  return JSON.parse(action.result_json).automation_id as AutomationID;
}

function issueCount(f: AutonomyFixture): number {
  return f.db.sqlite.query<{ n: number }, []>("select count(*) as n from issues").get()!.n;
}

function reminderAttention(f: AutonomyFixture) {
  return listAttentionInboxItems(f.db, {}).filter((item) => item.primary_intent === REMINDER_DUE_INTENT);
}

async function runDue(f: AutonomyFixture, now: Date) {
  return await runDueAutomations({ database: f.db, executeAutomation: createNativeAutomationExecutor({ database: f.db }), now });
}

describe("reminder.create carrier", () => {
  test("an inbox reminder from an unbound chat schedules a control-plane reminder with its content", async () => {
    const f = await setup();
    const automationId = await approveReminder(f, "2026-11-02T01:00:00.000Z");
    expect(getAutomation(f.db, automationId)).toMatchObject({
      owner: { kind: "control_plane", control_plane_id: "local" }, workflow_ref: REMINDER_NOTIFY_WORKFLOW_REF,
      next_run_at: "2026-11-02T01:00:00.000Z", status: "active"
    });
    expect(getReminderByAutomation(f.db, automationId)).toMatchObject({
      title: "交周报", summary: "明早九点交周报", source: "demo-im", project_id: "", inbox_chat_id: f.chats["chat-a"],
      evidence_refs: [`external_event:${f.ids.a1}`], status: "scheduled"
    });
  });

  test("a project is kept as the owner when the payload has one", async () => {
    const f = await setup();
    const automationId = await approveReminder(f, "2026-11-02T01:00:00.000Z", { project_id: "demo-project" });
    expect(getAutomation(f.db, automationId)?.owner).toEqual({ kind: "project", project_id: "demo-project" });
  });

  test("when due, the reminder lands in Attention only once and never creates an Issue or Run", async () => {
    const f = await setup();
    const automationId = await approveReminder(f, "2026-11-02T01:00:00.000Z", { project_id: "demo-project" });
    const before = issueCount(f);
    expect(await runDue(f, new Date("2026-11-01T23:00:00.000Z"))).toMatchObject({ scanned: 0 });
    const result = await runDue(f, new Date("2026-11-02T01:00:10.000Z"));
    expect(result).toMatchObject({ executed: 1, failed: 0 });
    expect(issueCount(f)).toBe(before);
    const items = reminderAttention(f);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ title: "提醒：交周报", urgency: "high" });
    expect(items[0]!.summary).toContain("明早九点交周报");
    expect(getReminderByAutomation(f.db, automationId)).toMatchObject({ status: "delivered", attention_item_id: items[0]!.id });
    // 手动触发的一次性提醒不会再次到期
    expect(await runDue(f, new Date("2026-11-03T01:00:00.000Z"))).toMatchObject({ scanned: 0 });
    expect(reminderAttention(f)).toHaveLength(1);
    expect(listAutomationRuns(f.db, automationId).map((run) => run.status)).toEqual(["succeeded"]);
  });

  test("a missed reminder is still delivered late instead of being skipped", async () => {
    const f = await setup();
    const automationId = await approveReminder(f, "2026-11-02T01:00:00.000Z");
    expect(await runDue(f, new Date("2026-11-02T09:00:00.000Z"))).toMatchObject({ executed: 1, skipped: 0 });
    expect(reminderAttention(f)[0]!.summary).toContain("现补发");
    expect(getReminderByAutomation(f.db, automationId)?.status).toBe("delivered");
  });

  test("with a personal notify route it is pushed there and nowhere else (never to the source chat)", async () => {
    const f = await setup();
    expect((await f.call("/api/pi/reminders/settings", { method: "PUT", json: { notify_route: { channel: "telegram", chat_id: "self-dm" } }, headers: MANAGED })).status)
      .toBe(403);
    expect((await f.call("/api/pi/reminders/settings", { method: "PUT", json: { notify_route: { channel: "telegram" } } })).status).toBe(400);
    const put = await f.call("/api/pi/reminders/settings", { method: "PUT", json: { notify_route: { channel: "telegram", chat_id: "self-dm" } } });
    expect(put.body).toEqual({ notify_route: { channel: "telegram", chat_id: "self-dm", thread_id: "" } });
    expect((await f.call("/api/pi/reminders/settings")).body.notify_route.chat_id).toBe("self-dm");

    await approveReminder(f, "2026-11-02T01:00:00.000Z");
    await runDue(f, new Date("2026-11-02T01:00:10.000Z"));
    const intents = f.db.sqlite.query<{ target_channel: string; target_chat_id: string; decision: string; kind: string }, []>(
      "select target_channel, target_chat_id, decision, kind from pi_notification_intents where kind='reminder_due'"
    ).all();
    expect(intents).toEqual([{ target_channel: "telegram", target_chat_id: "self-dm", decision: "send_now", kind: "reminder_due" }]);
    expect(reminderAttention(f)).toHaveLength(1);

    expect((await f.call("/api/pi/reminders/settings", { method: "PUT", json: { notify_route: null } })).body).toEqual({ notify_route: null });
  });

  test("App-only: a due reminder lands in the App thread once and counts as delivered", async () => {
    const f = await setup();
    appPhone(f);
    const automationId = await approveNoEvidenceReminder(f);
    expect(await runDue(f, new Date("2026-11-02T01:00:10.000Z"))).toMatchObject({ executed: 1, failed: 0 });
    const reminder = getReminderByAutomation(f.db, automationId)!;
    expect(reminder.status).toBe("delivered");
    expect(reminder.delivery_detail).toContain("app_message=contact:reminder:");
    expect(appMessages(f)).toEqual([{ role: "xuanwu", text: "提醒：喝水" }]);
    await runDue(f, new Date("2026-11-03T01:00:10.000Z"));
    expect(appMessages(f)).toHaveLength(1);
  });

  test("with a notify route the App gets no extra reminder message", async () => {
    const f = await setup();
    appPhone(f);
    await f.call("/api/pi/reminders/settings", { method: "PUT", json: { notify_route: { channel: "telegram", chat_id: "self-dm" } } });
    await approveNoEvidenceReminder(f);
    await runDue(f, new Date("2026-11-02T01:00:10.000Z"));
    expect(appMessages(f)).toHaveLength(0);
  });

  test("a reminder with no evidence and no notify route fails visibly as undeliverable", async () => {
    const f = await setup();
    const created = createPendingPiAction(f.db, { source: "pi_tool" }, {
      actionType: "reminder.create", payload: { title: "喝水", due_at: "2026-11-02T01:00:00.000Z" },
      riskOverride: { requiresConfirmation: false, riskLevel: "low" }
    }) as { action_id: string };
    const { executeApprovedPiAction } = await import("./piActionDecision.ts");
    const action = await executeApprovedPiAction({ database: f.db }, created.action_id);
    const automationId = JSON.parse(action.result_json).automation_id as AutomationID;
    const result = await runDue(f, new Date("2026-11-02T01:00:10.000Z"));
    expect(result.failed + result.deadLettered).toBe(1);
    expect(getReminderByAutomation(f.db, automationId)?.status).toBe("undeliverable");
  });

  test("the chosen contact overrides the legacy reminder target without granting commands or using the source chat", async () => {
    const f = await setup();
    await f.call("/api/pi/reminders/settings", {
      method: "PUT", json: { notify_route: { channel: "feishu", chat_id: "legacy-self", thread_id: "legacy-thread" } }
    });
    writeContactSettings(f.db, { channel: "telegram", chat_id: "owner-contact", user_id: "", daily_limit: 1 });
    // 主会话未绑定审批身份，提醒也能投递；周日下班的用户定时提醒不受作息影响。
    await approveReminder(f, "2026-11-01T14:00:00.000Z");
    expect(await runDue(f, new Date("2026-11-01T14:00:10.000Z"))).toMatchObject({ executed: 1, failed: 0 });
    const intents = f.db.sqlite.query<{ target_channel: string; target_chat_id: string; target_thread_id: string; decision: string }, []>(
      "select target_channel,target_chat_id,target_thread_id,decision from pi_notification_intents where kind='reminder_due'"
    ).all();
    expect(intents).toEqual([{ target_channel: "telegram", target_chat_id: "owner-contact", target_thread_id: "", decision: "send_now" }]);
    // 只读兼容，旧值不被自动迁移或删除。
    expect((await f.call("/api/pi/reminders/settings")).body.notify_route).toEqual({
      channel: "feishu", chat_id: "legacy-self", thread_id: "legacy-thread"
    });
  });

  test("an auto-released inbox reminder from an unbound chat now executes", async () => {
    const f = await setup();
    await f.call(`/api/pi/action-proposals/${f.inboxProposal().id}/approve`, { method: "POST", json: { decision: "approve_always" } });
    const result = await runInboxProposalAutonomy(f.context, f.inboxProposal().id);
    expect(result.status).toBe("auto_executed");
  });
});
