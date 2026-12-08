import { describe, expect, test } from "bun:test";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { getPiAction, listPiActions } from "../../db/repositories/pi/actions.ts";
import { findAutonomyRule, getAutonomyRule, listAutonomyRules, type AutonomyRuleRecord } from "../../db/repositories/pi/autonomyRules.ts";
import { getPiMemoryItem } from "../../db/repositories/pi/memoryItems.ts";
import { listAttentionInboxItems } from "../../db/repositories/intakeRuns.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { buildTriageContext } from "../../pi/inbox/triageContext.ts";
import { INBOX_AUTONOMY_SUGGESTION_INTENT } from "../../pi/actions/inboxAutonomyRecords.ts";
import { createPendingPiAction } from "../../pi/actions/actionEngine.ts";
import { runInboxProposalAutonomy } from "./piInboxAutonomyExecution.ts";
import { audits, autonomyFixture, MANAGED, SOURCE, type AutonomyFixture } from "./piInboxAutonomy.testFixture.ts";
import { useProcessTimeZone } from "../../testing/timeZone.ts";
import { writeInboxAutonomySettings } from "../../pi/actions/inboxAutonomySettings.ts";

// 这些用例按 Asia/Shanghai 写的作息与时刻；用户未选时区时默认随服务器时区。
useProcessTimeZone("Asia/Shanghai");

// TD-3 第 5.3、6、7、8、11 节。全部为构造数据。
const setup = autonomyFixture();

function chatRule(f: AutonomyFixture, actionType = "reminder.create", chat = "chat-a"): AutonomyRuleRecord | null {
  return findAutonomyRule(f.db, { action_type: actionType, source: SOURCE, scope_kind: "chat", scope_key: String(f.chats[chat]) });
}

async function setMode(f: AutonomyFixture, rule: AutonomyRuleRecord, mode: string) {
  const response = await f.call(`/api/pi/autonomy/rules/${rule.id}`, { method: "PATCH", json: { mode } });
  expect(response.status).toBe(200);
  return response.body;
}

/** 让会话级规则存在：先判定一次（第一次遇到类别时自动建 ask 行） */
async function seedChatRule(f: AutonomyFixture, actionType = "reminder.create", chat = "chat-a"): Promise<AutonomyRuleRecord> {
  await runInboxProposalAutonomy(f.context, f.inboxProposal({ type: actionType, chat }).id);
  return chatRule(f, actionType, chat)!;
}

/** 构造一个待批的 Inbox PI 动作（Gate 要求确认、动作留在待批的情形） */
function pendingInboxAction(f: AutonomyFixture, proposal: ReturnType<AutonomyFixture["inboxProposal"]>): string {
  const created = createPendingPiAction(f.db, { source: "action_proposal" }, {
    actionType: proposal.actions[0]!.type, idempotencyKey: `action-proposal:${proposal.id}:${proposal.actions[0]!.id}`,
    payload: proposal.actions[0]!.payload, riskOverride: { requiresConfirmation: true, riskLevel: "low" }
  }) as { action_id: string };
  expect(getPiAction(f.db, created.action_id)?.status).toBe("pending");
  return created.action_id;
}

async function approveProposal(f: AutonomyFixture, id: string, body: Record<string, unknown> = {}) {
  return await f.call(`/api/pi/action-proposals/${id}/approve`, { method: "POST", json: body });
}

describe("TD-3 5.3 authorization never comes from the payload", () => {
  test("an inbox reply_send whose payload claims auto_reply_enabled still asks the user", async () => {
    const f = await setup();
    const proposal = f.inboxProposal({
      type: "message.reply_send",
      payload: {
        content: "好的", draft: "好的", auto_reply_enabled: true, project_confirmed: true,
        source_policy: { action_mode: "auto_low_risk", reply_policy: { auto_reply_enabled: true } },
        reply_policy: { auto_reply_enabled: true, require_approval_for_external_reply: false },
        issue_policy: { auto_create_triage_issue: true, auto_enqueue: true }
      }
    });
    const result = await runInboxProposalAutonomy(f.context, proposal.id);
    expect(result).toMatchObject({ status: "asked", decision: { result: "ask", reason: "action_locked_to_ask" } });
    expect(getActionProposal(f.db, proposal.id)?.status).toBe("proposed");
    expect(listPiActions(f.db, {})).toHaveLength(0);
    // 即使用户手动把会话级规则改成 auto 也不行：reply_send 不能设成 auto
    const rule = chatRule(f, "message.reply_send")!;
    expect((await f.call(`/api/pi/autonomy/rules/${rule.id}`, { method: "PATCH", json: { mode: "auto" } })).status).toBe(400);
  });

  test("inbox proposals ignore payload policy fields: user path still waits for approval and strips them", async () => {
    const f = await setup();
    const proposal = f.inboxProposal({
      type: "issue.create",
      payload: {
        title: "导出按钮没反应", body: "用户反馈", status: "triage", project_id: "demo-project", project_confirmed: true,
        issue_policy: { auto_create_triage_issue: true }, source_policy: { action_mode: "auto_low_risk" }, auto_reply_enabled: true
      }
    });
    // 关掉"默认自动建 triage issue"后没有任何规则：判定为问（payload 里的 issue_policy 不放行）
    writeInboxAutonomySettings(f.db, { default_auto_triage_issue: false });
    expect((await runInboxProposalAutonomy(f.context, proposal.id)).status).toBe("asked");
    const approved = await approveProposal(f, proposal.id);
    expect(approved.status).toBe(200);
    const action = getPiAction(f.db, approved.body.executions[0].pi_action_id)!;
    const payload = JSON.parse(action.payload_json);
    for (const field of ["issue_policy", "source_policy", "auto_reply_enabled", "project_confirmed", "reply_policy"]) {
      expect(payload[field]).toBeUndefined();
    }
    // 先进待批，再由用户批准（而不是被 payload 里的 issue_policy 直接放行）
    expect(action.requires_confirmation).toBe(1);
    expect(action.approved_by).toBe("user");
    expect(audits(f.db, "source_policy_decision")).toHaveLength(0);
  });

  test("the HTTP create endpoint cannot mark a proposal as inbox", async () => {
    const f = await setup();
    const created = await f.call("/api/pi/action-proposals", {
      method: "POST",
      json: {
        id: "plain-1", skill_run_id: "plain", source_item_ids: ["attention_inbox_item:1"], summary: "plain", origin: "inbox",
        actions: [{ type: "issue.create", risk: "low", requires_approval: true, payload: { title: "x", status: "triage", project_id: "demo-project" } }]
      }
    });
    // HTTP 创建接口不接受 origin：仍是普通提案
    expect(created.body.origin).toBe("");
  });
});

describe("TD-3 第 5 节自动执行与第 7 节计数", () => {
  test("rule auto executes the proposal, counts auto_runs and respects the daily cap", async () => {
    const f = await setup();
    const rule = await seedChatRule(f);
    expect(rule).toMatchObject({ mode: "ask", updated_by: "", label: "chat-a-label" });
    await setMode(f, rule, "auto");
    expect((await f.call("/api/pi/autonomy/settings", { method: "PUT", json: { daily_cap: 1 } })).body.daily_cap).toBe(1);

    const first = await runInboxProposalAutonomy(f.context, f.inboxProposal().id);
    expect(first).toMatchObject({ status: "auto_executed", decision: { result: "auto", reason: "rule_auto", rule_id: rule.id } });
    const action = getPiAction(f.db, first.pi_action_id!)!;
    expect(action.status).toBe("completed");
    expect(action.requires_confirmation).toBe(0);
    expect(getAutonomyRule(f.db, rule.id)).toMatchObject({ auto_runs: 1, approved_count: 0, streak: 0 });
    expect(audits(f.db, "inbox.autonomy_auto_executed")).toHaveLength(1);

    const second = await runInboxProposalAutonomy(f.context, f.inboxProposal().id);
    expect(second).toMatchObject({ status: "asked", decision: { reason: "daily_cap_reached" } });
    const list = await f.call("/api/pi/autonomy/rules");
    expect(list.body.find((item: { id: number }) => item.id === rule.id)).toMatchObject({ auto_runs: 1, mode: "auto", explicit: true });
    expect(list.body.find((item: { id: number }) => item.id === rule.id).last_auto_at).not.toBe("");
    // 每次判定都有审计
    expect(audits(f.db, "inbox.autonomy_decision").map((event) => event.reason)).toEqual(["rule_ask", "rule_auto", "daily_cap_reached"]);
  });

  test("deny rejects the proposal as the autonomy actor without counting a user rejection", async () => {
    const f = await setup();
    const rule = await seedChatRule(f);
    await setMode(f, rule, "deny");
    const proposal = f.inboxProposal();
    expect((await runInboxProposalAutonomy(f.context, proposal.id)).status).toBe("denied");
    expect(getActionProposal(f.db, proposal.id)).toMatchObject({ status: "rejected", decided_by: "inbox_autonomy", decision_reason: "rule_deny" });
    expect(getAutonomyRule(f.db, rule.id)).toMatchObject({ rejected_count: 0, mode: "deny" });
  });

  test("a user approval only counts on the chat-level rule; reply_send is counted too", async () => {
    const f = await setup();
    const rule = await seedChatRule(f);
    const proposal = f.inboxProposal();
    expect((await runInboxProposalAutonomy(f.context, proposal.id)).status).toBe("asked");
    expect((await approveProposal(f, proposal.id)).status).toBe(200);
    expect(getAutonomyRule(f.db, rule.id)).toMatchObject({ streak: 1, approved_count: 1 });
    expect(listAutonomyRules(f.db).filter((item) => item.scope_kind !== "chat")).toHaveLength(0);

    const reply = f.inboxProposal({ type: "message.reply_send" });
    await runInboxProposalAutonomy(f.context, reply.id);
    await approveProposal(f, reply.id);
    expect(chatRule(f, "message.reply_send")).toMatchObject({ approved_count: 1, streak: 1 });
  });

  test("rejecting resets the chat streak, counts it, and turns chat/person/source auto back to ask", async () => {
    const f = await setup();
    const rule = await seedChatRule(f);
    // 先攒两次批准
    for (let i = 0; i < 2; i++) await approveProposal(f, f.inboxProposal().id);
    expect(getAutonomyRule(f.db, rule.id)?.streak).toBe(2);
    // 用户把人级和来源级放开（经 approve_always 选择范围）
    await approveProposal(f, f.inboxProposal().id, { decision: "approve_always", scope_kind: "person" });
    await approveProposal(f, f.inboxProposal().id, { decision: "approve_always", scope_kind: "source" });
    const person = findAutonomyRule(f.db, { action_type: "reminder.create", source: SOURCE, scope_kind: "person", scope_key: "u-alice" })!;
    const source = findAutonomyRule(f.db, { action_type: "reminder.create", source: SOURCE, scope_kind: "source", scope_key: "" })!;
    expect([person.mode, source.mode]).toEqual(["auto", "auto"]);
    expect(getAutonomyRule(f.db, rule.id)?.streak).toBe(4);

    const rejected = await f.call(`/api/pi/action-proposals/${f.inboxProposal().id}/reject`, { method: "POST", json: { reason: "不需要" } });
    expect(rejected.status).toBe(200);
    expect(getAutonomyRule(f.db, rule.id)).toMatchObject({ streak: 0, rejected_count: 1, approved_count: 4 });
    expect(getAutonomyRule(f.db, person.id)?.mode).toBe("ask");
    expect(getAutonomyRule(f.db, source.id)?.mode).toBe("ask");
    const changes = audits(f.db, "inbox.autonomy_rule_changed").map((event) => JSON.parse(event.payload_json));
    expect(changes.filter((change) => change.via === "reject").map((change) => change.rule_id).sort()).toEqual([person.id, source.id].sort());
    // 受管记忆随规则停用
    expect(getPiMemoryItem(f.db, getAutonomyRule(f.db, person.id)!.memory_item_id)?.disabled).toBe(1);
  });

  test("rejecting a pending inbox PI action through the decision endpoint also counts and reverts auto", async () => {
    const f = await setup();
    const rule = await seedChatRule(f);
    await setMode(f, rule, "auto");
    const proposal = f.inboxProposal();
    const actionId = pendingInboxAction(f, proposal);
    expect((await f.call(`/api/pi/actions/${actionId}/decision`, { method: "POST", json: { decision: "reject", reason: "不对" } })).status).toBe(200);
    expect(getAutonomyRule(f.db, rule.id)).toMatchObject({ mode: "ask", rejected_count: 1, streak: 0 });
    // 已驳回的动作再驳回不重复计数
    await f.call(`/api/pi/actions/${actionId}/decision`, { method: "POST", json: { decision: "reject" } });
    expect(getAutonomyRule(f.db, rule.id)?.rejected_count).toBe(1);
  });
});

describe("TD-3 第 6 节 mode 的写入途径", () => {
  test("approve_always on an inbox proposal writes auto at the chosen scope (default chat), audits and syncs memory", async () => {
    const f = await setup();
    const proposal = f.inboxProposal();
    const approved = await approveProposal(f, proposal.id, { decision: "approve_always" });
    expect(approved.status).toBe(200);
    expect(approved.body.executions[0].execution_status).toBe("completed");
    const rule = chatRule(f)!;
    expect(rule).toMatchObject({ mode: "auto", updated_by: "owner", streak: 1, approved_count: 1 });
    const change = JSON.parse(audits(f.db, "inbox.autonomy_rule_changed")[0]!.payload_json);
    expect(change).toMatchObject({ rule_id: rule.id, before_mode: "ask", after_mode: "auto", via: "approve_always", proposal_id: proposal.id });
    const memory = getPiMemoryItem(f.db, rule.memory_item_id)!;
    expect(memory).toMatchObject({
      authority: "user_explicit", kind: "workflow", scope: "global", managed_by: "autonomy_rule", source_type: "autonomy_rule",
      source_id: String(rule.id), disabled: 0
    });
    expect(memory.content).toBe("demo-im里『chat-a-label』这个会话引起的建提醒，可以直接建，不用问我。");
    // 下一次同类直接自动
    expect((await runInboxProposalAutonomy(f.context, f.inboxProposal().id)).status).toBe("auto_executed");
  });

  test("approve_always is refused for reply_send and for non-inbox proposals; managed executors get 403", async () => {
    const f = await setup();
    const reply = f.inboxProposal({ type: "message.reply_send" });
    const refused = await approveProposal(f, reply.id, { decision: "approve_always" });
    expect(refused.status).toBe(400);
    expect(chatRule(f, "message.reply_send")?.mode ?? "ask").toBe("ask");
    const managed = await f.call(`/api/pi/action-proposals/${f.inboxProposal().id}/approve`, {
      method: "POST", json: { decision: "approve_always" }, headers: MANAGED
    });
    expect(managed.status).toBe(403);
    const plain = await f.call("/api/pi/action-proposals", {
      method: "POST", json: { id: "plain-2", skill_run_id: "plain", source_item_ids: ["attention_inbox_item:1"], summary: "plain",
        actions: [{ type: "reminder.create", risk: "low", requires_approval: true, payload: { title: "x", project_id: "demo-project" } }] }
    });
    expect((await approveProposal(f, plain.body.id, { decision: "approve_always" })).status).toBe(400);
  });

  test("approve_always through /api/pi/actions/:id/decision with scope_kind=person", async () => {
    const f = await setup();
    const rule = await seedChatRule(f);
    await setMode(f, rule, "auto");
    const created = { action_id: pendingInboxAction(f, f.inboxProposal()) };
    const decided = await f.call(`/api/pi/actions/${created.action_id}/decision`, {
      method: "POST", json: { decision: "approve_always", scope_kind: "person" }
    });
    expect(decided.status).toBe(200);
    expect(findAutonomyRule(f.db, { action_type: "reminder.create", source: SOURCE, scope_kind: "person", scope_key: "u-alice" }))
      .toMatchObject({ mode: "auto", updated_by: "owner", label: "u-alice-name" });
    expect(getAutonomyRule(f.db, rule.id)).toMatchObject({ approved_count: 1, streak: 1 });
    expect((await f.call(`/api/pi/actions/${created.action_id}/decision`, { method: "POST", json: { decision: "approve_always", scope_kind: "bogus" } })).status)
      .toBe(200); // 已完成的动作不再处理
  });

  test("flagging an automatic action resets streak, reverts auto and records the reason; non-auto actions are refused", async () => {
    const f = await setup();
    const rule = await seedChatRule(f);
    for (let i = 0; i < 2; i++) await approveProposal(f, f.inboxProposal().id);
    await setMode(f, rule, "auto");
    const result = await runInboxProposalAutonomy(f.context, f.inboxProposal().id);
    expect(result.status).toBe("auto_executed");
    expect((await f.call(`/api/pi/actions/${result.pi_action_id}/flag`, { method: "POST", json: { reason: "提醒时间错了" }, headers: MANAGED })).status).toBe(403);
    const flagged = await f.call(`/api/pi/actions/${result.pi_action_id}/flag`, { method: "POST", json: { reason: "提醒时间错了" } });
    expect(flagged.status).toBe(200);
    expect(flagged.body).toMatchObject({ reverted: true, already_flagged: false, rule: { mode: "ask", streak: 0 } });
    expect(audits(f.db, "inbox.autonomy_flagged")[0]).toMatchObject({ reason: "提醒时间错了", actor: "owner" });
    expect(JSON.parse(audits(f.db, "inbox.autonomy_rule_changed").at(-1)!.payload_json)).toMatchObject({ via: "flag", after_mode: "ask" });
    expect((await f.call(`/api/pi/actions/${result.pi_action_id}/flag`, { method: "POST", json: {} })).body.already_flagged).toBe(true);

    const manual = await approveProposal(f, f.inboxProposal().id);
    expect((await f.call(`/api/pi/actions/${manual.body.executions[0].pi_action_id}/flag`, { method: "POST", json: {} })).status).toBe(409);
  });

  test("reset turns every auto back to ask and keeps the counters", async () => {
    const f = await setup();
    await approveProposal(f, f.inboxProposal().id, { decision: "approve_always" });
    await approveProposal(f, f.inboxProposal({ chat: "chat-b" }).id, { decision: "approve_always" });
    await runInboxProposalAutonomy(f.context, f.inboxProposal().id);
    expect(listAutonomyRules(f.db, { mode: "auto" })).toHaveLength(2);
    expect((await f.call("/api/pi/autonomy/reset", { method: "POST", json: {}, headers: MANAGED })).status).toBe(403);
    const reset = await f.call("/api/pi/autonomy/reset", { method: "POST", json: {} });
    expect(reset.body.reset).toBe(2);
    expect(listAutonomyRules(f.db, { mode: "auto" })).toHaveLength(0);
    expect(chatRule(f)).toMatchObject({ mode: "ask", approved_count: 1, auto_runs: 1 });
    expect(JSON.parse(audits(f.db, "inbox.autonomy_rule_changed").at(-1)!.payload_json).via).toBe("reset");
  });

  test("streak reaching the threshold suggests once in Attention, not again within 7 days; accepting writes auto", async () => {
    const f = await setup();
    const suggestions = () => listAttentionInboxItems(f.db, {}).filter((item) => item.primary_intent === INBOX_AUTONOMY_SUGGESTION_INTENT);
    for (let i = 0; i < 4; i++) await approveProposal(f, f.inboxProposal().id);
    expect(suggestions()).toHaveLength(0);
    await approveProposal(f, f.inboxProposal().id);
    expect(suggestions()).toHaveLength(1);
    const rule = chatRule(f)!;
    expect(rule.streak).toBe(5);
    expect(rule.mode).toBe("ask"); // 提示不会自己放开
    expect(rule.suggested_at).not.toBe("");
    await approveProposal(f, f.inboxProposal().id);
    expect(suggestions()).toHaveLength(1);
    // 7 天后再次达到阈值才会再提示
    f.db.sqlite.run("update pi_autonomy_rules set suggested_at=? where id=?", [new Date(Date.now() - 8 * 86400_000).toISOString(), rule.id]);
    await approveProposal(f, f.inboxProposal().id);
    expect(suggestions()).toHaveLength(2);
    expect(audits(f.db, "inbox.autonomy_suggestion_shown")).toHaveLength(2);

    const accepted = await f.call(`/api/pi/autonomy/rules/${rule.id}/suggestion`, { method: "POST", json: { accept: true } });
    expect(accepted.body).toMatchObject({ changed: true, rule: { mode: "auto" } });
    expect(suggestions().every((item) => item.status === "actioned")).toBe(true);
    expect(audits(f.db, "inbox.autonomy_suggestion_response")[0]).toMatchObject({ decision: "accept" });
  });

  test("three high-scored unchanged Issue approvals suggest once; a revision interrupts calibration", async () => {
    for (const editSecond of [false, true]) {
      const f = await setup();
      const suggestions = () => listAttentionInboxItems(f.db, {}).filter((item) => item.primary_intent === INBOX_AUTONOMY_SUGGESTION_INTENT);
      for (let index = 0; index < 3; index++) {
        const proposal = f.inboxProposal({ type: "issue.create", payload: {
          title: `Deploy ${index}`, body: "DEV", status: "triage", project_id: "demo-project",
          source: SOURCE, source_kind: "inbox", origin: "external", inbox_chat_id: f.chats["chat-a"],
          self_start: { action_type: "issue.create", score: 85, reason: "known scope", source: "rule" }
        } });
        const overrides = editSecond && index === 1
          ? { action_edits: { [proposal.actions[0]!.id]: { payload: { title: "Revised title" } } } }
          : {};
        expect((await approveProposal(f, proposal.id, overrides)).status).toBe(200);
        expect(suggestions()).toHaveLength(index === 2 && !editSecond ? 1 : 0);
      }
    }
  });

  test("locked actions are counted but never suggested", async () => {
    const f = await setup();
    for (let i = 0; i < 6; i++) await approveProposal(f, f.inboxProposal({ type: "message.reply_send" }).id);
    expect(chatRule(f, "message.reply_send")?.streak).toBe(6);
    expect(listAttentionInboxItems(f.db, {}).filter((item) => item.primary_intent === INBOX_AUTONOMY_SUGGESTION_INTENT)).toHaveLength(0);
  });

  test("declining a suggestion only records the response", async () => {
    const f = await setup();
    for (let i = 0; i < 5; i++) await approveProposal(f, f.inboxProposal().id);
    const rule = chatRule(f)!;
    const declined = await f.call(`/api/pi/autonomy/rules/${rule.id}/suggestion`, { method: "POST", json: { accept: false } });
    expect(declined.body).toMatchObject({ changed: false, rule: { mode: "ask" } });
    expect(audits(f.db, "inbox.autonomy_suggestion_response")[0]).toMatchObject({ decision: "decline" });
  });
});

describe("TD-3 第 11 节接口", () => {
  test("settings GET/PUT validates values and audits changes; managed executors cannot write", async () => {
    const f = await setup();
    expect((await f.call("/api/pi/autonomy/settings")).body).toEqual({ enabled: true, daily_cap: null, suggest_streak: 3, skill_suggest_streak: 3, time_zone: "Asia/Shanghai", default_auto_triage_issue: true });
    expect((await f.call("/api/pi/autonomy/settings", { method: "PUT", json: { daily_cap: -1 } })).status).toBe(400);
    expect((await f.call("/api/pi/autonomy/settings", { method: "PUT", json: { enabled: "no" } })).status).toBe(400);
    expect((await f.call("/api/pi/autonomy/settings", { method: "PUT", json: { default_auto_triage_issue: "yes" } })).status).toBe(400);
    // 计日时区就是用户时区，只在设置 · 通用里改。
    expect((await f.call("/api/pi/autonomy/settings", { method: "PUT", json: { time_zone: "UTC" } })).status).toBe(400);
    expect((await f.call("/api/pi/autonomy/settings", { method: "PUT", json: { enabled: false }, headers: MANAGED })).status).toBe(403);
    expect((await f.call("/api/pi/autonomy/settings", { method: "PUT", json: { enabled: false, suggest_streak: 3 } })).body)
      .toMatchObject({ enabled: false, suggest_streak: 3 });
    expect(audits(f.db, "inbox.autonomy_settings_updated")).toHaveLength(1);
    // 总开关关闭：即使有 auto 规则也问
    const rule = await seedChatRule(f);
    await setMode(f, rule, "auto");
    expect((await runInboxProposalAutonomy(f.context, f.inboxProposal().id)).decision?.reason).toBe("autonomy_disabled");
  });

  test("PATCH validates mode, 404s unknown rules and rejects managed executors", async () => {
    const f = await setup();
    const rule = await seedChatRule(f);
    expect((await f.call(`/api/pi/autonomy/rules/${rule.id}`, { method: "PATCH", json: { mode: "always" } })).status).toBe(400);
    expect((await f.call("/api/pi/autonomy/rules/9999", { method: "PATCH", json: { mode: "ask" } })).status).toBe(404);
    expect((await f.call(`/api/pi/autonomy/rules/${rule.id}`, { method: "PATCH", json: { mode: "auto" }, headers: MANAGED })).status).toBe(403);
    expect(getAutonomyRule(f.db, rule.id)?.mode).toBe("ask");
  });

  test("triage context lists the actions already released for the chat, read from the rules table", async () => {
    const f = await setup();
    const chat = getInboxChat(f.db, f.chats["chat-a"]!)!;
    const before = buildTriageContext(f.db, { chat, events: [], pendingEventIds: [] });
    expect(before.autonomy_auto_actions).toEqual([]);
    expect(before.text).not.toContain("已由用户放开");
    await approveProposal(f, f.inboxProposal().id, { decision: "approve_always" });
    const after = buildTriageContext(f.db, { chat, events: [], pendingEventIds: [] });
    expect(after.autonomy_auto_actions).toEqual(["reminder.create"]);
    expect(after.text).toContain("- reminder.create");
    // 其他会话不受影响
    const other = buildTriageContext(f.db, { chat: getInboxChat(f.db, f.chats["chat-b"]!)!, events: [], pendingEventIds: [] });
    expect(other.autonomy_auto_actions).toEqual([]);
  });
});
