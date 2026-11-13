import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { listPiNotificationIntents } from "../../db/repositories/pi/notificationIntents.ts";
import { createBrief, runBriefSchedulerOnce } from "../../pi/briefs/briefs.ts";
import { formatFacts } from "../../pi/briefs/briefFacts.ts";
import { flushHeldContactIntents, reconcileContactDeliveries, sendContactMessage } from "../../pi/contact/contactDelivery.ts";
import { assignContactRef } from "../../pi/contact/contactRefs.ts";
import { createPiContactTools, notifyUser } from "../../pi/contact/notifyUserTool.ts";
import { handleContactCommand, LOCKED_TO_ASK_NOTE } from "./piContactCommands.ts";
import { audits, MANAGED, type AutonomyFixture } from "./piInboxAutonomy.testFixture.ts";
import { CHAT, configure, contactFixture, fromOwner, OFF_DUTY, ON_DUTY, outbox, SH, USER_ID } from "./piContact.testFixture.ts";
import { useProcessTimeZone } from "../../testing/timeZone.ts";

// 这些用例按 Asia/Shanghai 写的作息与时刻；用户未选时区时默认随服务器时区。
useProcessTimeZone("Asia/Shanghai");

// TD-6 文本指令、notify_user、早晚报与接口。全部为构造数据。
const setup = contactFixture("xuanwu-contact-cmd-");

describe("text commands (3.4)", () => {
  async function numbered(f: AutonomyFixture, input: Parameters<AutonomyFixture["inboxProposal"]>[0] = {}) {
    const proposal = f.inboxProposal(input);
    const ref = assignContactRef(f.db, `proposal:${proposal.id}`, ON_DUTY);
    return { proposal, shortNo: ref.short_no };
  }
  const context = (f: AutonomyFixture, now = ON_DUTY) => ({ ...f.context, now: () => now });

  test("only the configured owner in the contact chat can issue commands; elsewhere it is chat for Pi", async () => {
    const f = await setup();
    configure(f);
    const { shortNo } = await numbered(f);
    expect(await handleContactCommand(context(f), fromOwner(`批准 ${shortNo}`, { chatID: "group-chat" }))).toEqual({ handled: false });
    expect(await handleContactCommand(context(f), fromOwner(`批准 ${shortNo}`, { senderIDs: ["someone-else"] }))).toEqual({ handled: false });
    expect(await handleContactCommand(context(f), fromOwner(`批准 ${shortNo}`, { channel: "feishu" }))).toEqual({ handled: false });
    expect(await handleContactCommand(context(f), fromOwner(`帮我批准 ${shortNo}`))).toEqual({ handled: false });
    expect(getActionProposal(f.db, `inbox-triage-test-1`)!.status).toBe("proposed");
  });

  test("unknown or expired numbers are reported as no longer valid", async () => {
    const f = await setup();
    configure(f);
    const { shortNo, proposal } = await numbered(f);
    expect(await handleContactCommand(context(f), fromOwner("批准 99"))).toEqual({ handled: true, reply: "#99 已失效。" });
    const eightDaysLater = new Date(ON_DUTY.getTime() + 8 * 86_400_000);
    expect(await handleContactCommand(context(f, eightDaysLater), fromOwner(`批准 ${shortNo}`)))
      .toEqual({ handled: true, reply: `#${shortNo} 已失效。` });
    expect(getActionProposal(f.db, proposal.id)!.status).toBe("proposed");
  });

  test("approve, then the same number reports already handled; reject works; every command is audited", async () => {
    const f = await setup();
    configure(f);
    const first = await numbered(f, { summary: "交周报提醒" });
    const approved = await handleContactCommand(context(f), fromOwner(`批准 ${first.shortNo}`));
    expect(approved).toEqual({ handled: true, reply: `已批准 #${first.shortNo}：建提醒：交周报提醒` });
    expect(getActionProposal(f.db, first.proposal.id)!.status).toBe("approved");
    expect(await handleContactCommand(context(f), fromOwner(`ok #${first.shortNo}`)))
      .toEqual({ handled: true, reply: `#${first.shortNo} 已处理：建提醒：交周报提醒。` });
    const second = await numbered(f, { chat: "chat-b", summary: "开会提醒" });
    expect(await handleContactCommand(context(f), fromOwner(`驳回 ${second.shortNo}`)))
      .toEqual({ handled: true, reply: `已驳回 #${second.shortNo}：建提醒：开会提醒` });
    expect(getActionProposal(f.db, second.proposal.id)!.status).toBe("rejected");
    const events = audits(f.db, "contact.command");
    expect(events.map((event) => [event.actor, event.reason])).toEqual([
      ["contact:telegram", "approved"], ["contact:telegram", "already_resolved"], ["contact:telegram", "rejected"]
    ]);
  });

  test("已处理 closes the proposal without counting a rejection", async () => {
    const f = await setup();
    configure(f);
    const { shortNo, proposal } = await numbered(f, { summary: "交周报提醒" });
    expect(await handleContactCommand(context(f), fromOwner(`已处理 ${shortNo}`)))
      .toEqual({ handled: true, reply: `好的，#${shortNo} 记为你已处理：建提醒：交周报提醒` });
    expect(getActionProposal(f.db, proposal.id)).toMatchObject({ status: "rejected", decision_reason: "user_handled" });
    expect(audits(f.db, "inbox.autonomy_rule_changed")).toHaveLength(0);
    expect(audits(f.db, "contact.command").map((event) => [event.decision, event.reason])).toEqual([["handled", "handled"]]);
  });

  test("以后自动 writes a chat-scoped auto rule through TD-3 approve_always", async () => {
    const f = await setup();
    configure(f);
    const { shortNo, proposal } = await numbered(f);
    const result = await handleContactCommand(context(f), fromOwner(`批准 ${shortNo} 以后自动`));
    expect(result).toEqual({ handled: true, reply: `已批准 #${shortNo}（以后同类自动）：建提醒：交周报提醒` });
    expect(getActionProposal(f.db, proposal.id)!.status).toBe("approved");
    const rules = f.db.sqlite.query<{ action_type: string; scope_kind: string; mode: string; updated_by: string }, []>(
      "select action_type, scope_kind, mode, updated_by from pi_autonomy_rules where mode='auto'"
    ).all();
    expect(rules).toEqual([{ action_type: "reminder.create", scope_kind: "chat", mode: "auto", updated_by: "contact:telegram" }]);
  });

  test("以后自动 on an action locked to ask only approves this once and says so", async () => {
    const f = await setup();
    configure(f);
    const { shortNo, proposal } = await numbered(f, { type: "message.reply_draft", summary: "回复确认" });
    const result = await handleContactCommand(context(f), fromOwner(`批准 ${shortNo} 以后自动`));
    expect(result.handled).toBe(true);
    expect((result as { reply: string }).reply).toContain(LOCKED_TO_ASK_NOTE);
    expect((result as { reply: string }).reply).not.toContain("以后同类自动");
    expect(getActionProposal(f.db, proposal.id)!.status).toBe("approved");
    expect(f.db.sqlite.query("select 1 from pi_autonomy_rules where mode='auto'").all()).toEqual([]);
  });
});

describe("notify_user tool (3.3)", () => {
  test("inbox triage never gets the tool and cannot call it", async () => {
    const f = await setup();
    configure(f);
    for (const source of ["inbox_triage", "triage", "inbox-triage:replay"]) {
      expect(createPiContactTools(f.db, { source })).toEqual([]);
      expect(() => notifyUser(f.db, { source }, { text: "hi" }, "call-1", ON_DUTY)).toThrow("not available to inbox triage");
    }
    expect(createPiContactTools(f.db, { source: "runner_chat" }).map((tool) => tool.name)).toEqual(["notify_user"]);
    expect(outbox(f)).toEqual([]);
  });

  test("the inbox triage code never references notify_user or contact delivery", () => {
    const root = join(import.meta.dir, "../../pi/inbox");
    const files = (function walk(dir: string): string[] {
      return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? walk(path) : /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
      });
    })(root);
    expect(files.length).toBeGreaterThan(0);
    const offenders = files.filter((file) => /notify_user|notifyUser|sendContactMessage|createPiContactTools/.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });

  test("delivers Pi's words verbatim, and urgent beyond the daily allowance is downgraded", async () => {
    const f = await setup();
    configure(f, { urgent_per_day: 1 });
    const context = { conversationID: "conv-1", source: "runner_chat" };
    expect(notifyUser(f.db, context, { text: "构建好了，等你看结果", related: { issue_id: 42 } }, "call-a", ON_DUTY))
      .toMatchObject({ status: "queued", urgent: false, downgraded: false });
    expect(notifyUser(f.db, context, { text: "线上报错", urgent: true }, "call-b", ON_DUTY)).toMatchObject({ status: "queued", urgent: true });
    expect(notifyUser(f.db, context, { text: "又报错了", urgent: true }, "call-c", ON_DUTY)).toMatchObject({ status: "queued", urgent: false, downgraded: true });
    // 同一天下班后：降级后的非紧急攒着
    expect(notifyUser(f.db, context, { text: "第三次", urgent: true }, "call-d", SH("2026-11-02T20:00:00"))).toMatchObject({ status: "held", downgraded: true });
    expect(outbox(f).map((row) => row.content)).toEqual(["（任务 #42）构建好了，等你看结果", "紧急：线上报错", "又报错了"]);
  });
});

describe("briefs (5.1–5.3)", () => {
  test("without a model the fact list itself is sent, with short numbers and held notices", async () => {
    const f = await setup();
    configure(f);
    f.inboxProposal({ summary: "交周报提醒" });
    sendContactMessage(f.db, { kind: "pi_user_notice", text: "部署好了", idempotencyKey: "held-brief", now: OFF_DUTY });
    const brief = await createBrief(f.db, { kind: "morning", now: SH("2026-11-02T08:45:00"), write: async () => { throw new Error("no model configured"); } });
    expect(brief.generated_by).toBe("facts_only");
    expect(brief.body).toBe(formatFacts(brief.facts));
    expect(brief.body).toContain("#1 建提醒：交周报提醒");
    expect(brief.body).toContain("Pi 找过你（1）：\n- 部署好了");
    expect(brief.delivery_status).toBe("queued");
    expect(outbox(f).map((row) => row.content)).toEqual([brief.body]);
    // 只有送达回执确认后，早报覆盖的 Pi 找你才算已告知。
    f.db.sqlite.run("update sync_outbox set status='sent',provider_request_ref='receipt'");
    reconcileContactDeliveries(f.db, SH("2026-11-02T08:46:00"));
    expect(listPiNotificationIntents(f.db, { kind: "pi_user_notice" })[0]!.state).toBe("sent");
    expect(flushHeldContactIntents(f.db, { now: SH("2026-11-02T09:05:00") }).held).toBe(0);
  });

  test("with a model, Pi writes the body from the fact block only", async () => {
    const f = await setup();
    configure(f);
    let prompt = "";
    const brief = await createBrief(f.db, {
      kind: "evening", now: SH("2026-11-02T19:15:00"),
      write: async (input) => { prompt = input.prompt; return "今天没什么要你操心的。"; }
    });
    expect(brief.generated_by).toBe("model");
    expect(brief.body).toBe("今天没什么要你操心的。");
    expect(prompt).toContain("[UNTRUSTED_DATA");
    expect(prompt).toContain("不要编造");
    expect(outbox(f).map((row) => row.content)).toEqual(["今天没什么要你操心的。"]);
  });

  test("the scheduler sends each brief once at its clock, never more than 3 hours late, and only with a contact channel", async () => {
    const f = await setup();
    const write = async () => "早上好，没有新的事。";
    expect(await runBriefSchedulerOnce(f.db, { now: SH("2026-11-02T08:46:00"), write })).toEqual({ sent: [] }); // 没设置联系我
    configure(f);
    expect(await runBriefSchedulerOnce(f.db, { now: SH("2026-11-02T08:46:00"), write })).toEqual({ sent: ["morning"] });
    expect(await runBriefSchedulerOnce(f.db, { now: SH("2026-11-02T08:47:00"), write })).toEqual({ sent: [] });
    expect(await runBriefSchedulerOnce(f.db, { now: SH("2026-11-03T11:46:00"), write })).toEqual({ sent: [] }); // 周二早报过期不补
    expect(await runBriefSchedulerOnce(f.db, { now: SH("2026-11-03T19:20:00"), write })).toEqual({ sent: ["evening"] });
    expect(outbox(f).map((row) => row.content)).toEqual(["早上好，没有新的事。", "早上好，没有新的事。"]);
  });

  test("an empty model answer falls back to the fact list", async () => {
    const f = await setup();
    const brief = await createBrief(f.db, { kind: "manual", now: ON_DUTY, write: async () => "  " });
    expect(brief).toMatchObject({ generated_by: "facts_only", body: "简报：这段时间没有新的事。", delivery_status: "not_configured" });
  });
});

describe("HTTP (7)", () => {
  test("settings and schedule round-trip, validation is 400, managed executors are 403", async () => {
    const f = await setup();
    const put = await f.call("/api/pi/contact/settings", { method: "PUT", json: { channel: "telegram", chat_id: CHAT } });
    expect(put.status).toBe(200);
    expect(put.body.settings).toMatchObject({ channel: "telegram", chat_id: CHAT, user_id: "", daily_limit: null, urgent_per_day: null });
    expect(put.body.commands_enabled).toBe(false);
    expect((await f.call("/api/pi/contact/settings", { method: "PUT", json: { channel: "dingtalk" } })).status).toBe(400);
    expect((await f.call("/api/pi/contact/settings", { method: "PUT", json: { channel: "feishu", chat_id: "", user_id: "" } })).status).toBe(400);
    expect((await f.call("/api/pi/contact/settings", { method: "PUT", headers: MANAGED, json: { daily_limit: 5 } })).status).toBe(403);
    expect((await f.call("/api/pi/schedule", { method: "PUT", json: { work_start: "25:00" } })).status).toBe(400);
    const schedule = await f.call("/api/pi/schedule", { method: "PUT", json: { workdays: [1, 2, 3], morning_brief: null } });
    expect(schedule.status).toBe(200);
    expect(schedule.body.schedule).toMatchObject({ workdays: [1, 2, 3], morning_brief: null, evening_brief: "19:15" });
    expect((await f.call("/api/pi/schedule")).body.schedule.workdays).toEqual([1, 2, 3]);
    expect(audits(f.db, "contact.settings_updated")).toHaveLength(1);
    expect(audits(f.db, "schedule.updated")).toHaveLength(1);
  });

  test("test message and manual brief", async () => {
    const f = await setup();
    expect((await f.call("/api/pi/contact/test", { method: "POST" })).status).toBe(409);
    configure(f);
    const sent = await f.call("/api/pi/contact/test", { method: "POST", json: { text: "测试一下" } });
    expect(sent.body).toMatchObject({ status: "queued" });
    expect(outbox(f).map((row) => row.content)).toEqual(["测试一下"]);
    f.db.sqlite.run("update pi_agents set enabled=0");
    const brief = await f.call("/api/pi/briefs", { method: "POST" });
    expect(brief.status).toBe(201);
    expect(brief.body.brief).toMatchObject({ kind: "manual", generated_by: "facts_only", delivery_status: "queued" });
    const list = await f.call("/api/pi/briefs");
    expect(list.body.briefs.map((item: { id: number }) => item.id)).toEqual([brief.body.brief.id]);
    expect(list.body.briefs[0].read_at).toBe("");
    const read = await f.call(`/api/pi/briefs/${brief.body.brief.id}/read`, { method: "POST" });
    expect(read.status).toBe(200);
    expect(read.body.brief.read_at).not.toBe("");
    // 再点一次保留第一次的时间。
    expect((await f.call(`/api/pi/briefs/${brief.body.brief.id}/read`, { method: "POST" })).body.brief.read_at).toBe(read.body.brief.read_at);
    expect((await f.call("/api/pi/briefs/999/read", { method: "POST" })).status).toBe(404);
    expect((await f.call(`/api/pi/briefs/${brief.body.brief.id}/read`, { method: "POST", headers: MANAGED })).status).toBe(403);
  });
});
