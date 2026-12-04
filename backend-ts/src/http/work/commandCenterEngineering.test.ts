import { issueBody } from "../../pi/inbox/issueGoal.ts";
import { describe, expect, test } from "bun:test";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { getIssue } from "../../db/repositories/issues.ts";
import { getPiAction } from "../../db/repositories/pi/actions.ts";
import { findAutonomyRule } from "../../db/repositories/pi/autonomyRules.ts";
import { writeInboxAutonomySettings } from "../../pi/actions/inboxAutonomySettings.ts";
import { ingestInboxEvent } from "../../pi/inbox/inboxIngest.ts";
import { inboxDigest } from "../../pi/inbox/inboxDigest.ts";
import { useProcessTimeZone } from "../../testing/timeZone.ts";
import { runInboxProposalAutonomy } from "../pi/piInboxAutonomyExecution.ts";
import { autonomyFixture, SELF, SOURCE } from "../pi/piInboxAutonomy.testFixture.ts";
import { readInboxPersonalItems } from "./commandCenterInboxItems.ts";

// personal-agent-experience 5.1：工程活卡片、你自己回过的草稿作废、顶部汇报。全部为构造数据。
useProcessTimeZone("Asia/Shanghai");
const setup = autonomyFixture("xuanwu-engineering-");

describe("待我处理：工程活", () => {
  test("triage issues with a recognised project are created by default; unclear projects, explicit ask and the switch still ask", async () => {
    const f = await setup();
    const issue = (extra: Record<string, unknown> = {}) => f.inboxProposal({
      type: "issue.create",
      payload: { title: "部署 dev", body: "按 deploy.sh 部署", status: "triage", project_id: "demo-project", ...extra }
    });
    const created = await runInboxProposalAutonomy(f.context, issue().id);
    expect(created).toMatchObject({ status: "auto_executed", decision: { result: "auto", reason: "default_auto" } });
    expect(getPiAction(f.db, created.pi_action_id!)?.status).toBe("completed");
    // 项目没认出来或需要确认：问
    expect((await runInboxProposalAutonomy(f.context, issue({ project_id: "" }).id)).decision?.reason).toBe("rule_ask");
    expect((await runInboxProposalAutonomy(f.context, issue({ project_confirmation_required: true }).id)).decision?.reason).toBe("rule_ask");
    // 非 triage 状态：锁定为问
    expect((await runInboxProposalAutonomy(f.context, issue({ status: "todo" }).id)).decision?.reason).toBe("action_locked_to_ask");
    // 用户把这个会话显式设成"问我"：问
    const rule = findAutonomyRule(f.db, { action_type: "issue.create", source: SOURCE, scope_kind: "chat", scope_key: String(f.chats["chat-a"]) })!;
    expect((await f.call(`/api/pi/autonomy/rules/${rule.id}`, { method: "PATCH", json: { mode: "ask" } })).status).toBe(200);
    expect((await runInboxProposalAutonomy(f.context, issue().id)).status).toBe("asked");
    // 关掉总开关：问
    writeInboxAutonomySettings(f.db, { default_auto_triage_issue: false });
    expect((await runInboxProposalAutonomy(f.context, issue().id)).status).toBe("asked");
  });

  test("Pi builds the triage issue, and the card tells who asked, the quote, the plan and why this project", async () => {
    const f = await setup();
    const proposal = f.inboxProposal({
      type: "issue.create", event: "a2", summary: "导出按钮没反应",
      payload: { source: SOURCE, title: "修复导出按钮", body: `${issueBody({ goal: { text: "修好导出", basis: "惯例" }, work: "复现后修 onClick，再跑导出测试", limits: ["先别上正式"] })}\n\n## 来源\n- demo-im · chat-a`, status: "triage", project_id: "demo-project", project_confidence: 0.8 }
    });
    const result = await runInboxProposalAutonomy(f.context, proposal.id);
    expect(result.status).toBe("auto_executed");
    const card = readInboxPersonalItems(f.db).find((item) => item.inbox?.kind === "engineering");
    expect(card?.inbox).toMatchObject({
      title: "修复导出按钮", plan: "最终目的：修好导出（依据：惯例）\n\n复现后修 onClick，再跑导出测试\n\n限制：- 「先别上正式」（对方原话）", project_id: "demo-project", project_name: "Demo",
      project_confidence: 0.8, sender: "u-alice-name", quote: "顺便记个 bug：导出按钮没反应", chat: { label: "chat-a-label", source: SOURCE }
    });
    // 已经不再是待批的提案卡，不会一件事两张卡
    expect(readInboxPersonalItems(f.db).filter((item) => item.inbox?.kind === "triage_issue")).toHaveLength(0);
    expect(getIssue(f.db, Number(card?.inbox?.issue_id))?.status).toBe("triage");
    expect(inboxDigest(f.db).handled.auto_done).toBe(1);
  });

  test("replying yourself retires older reply drafts in that chat only", async () => {
    const f = await setup();
    const draft = f.inboxProposal({ type: "message.reply_draft" });
    const other = f.inboxProposal({ type: "message.reply_draft", chat: "chat-b" });
    ingestInboxEvent(f.db, {
      type: "event", id: "self-1", occurred_at: "2026-10-31T09:05:00.000Z", chat: { key: "chat-a", type: "direct", label: "chat-a-label" },
      thread_key: "", sender: { key: SELF, name: "me" }, is_self: true, text: "好的我来", truncated: false, reply_target: { chat: "chat-a" }, hints: {}, url: ""
    }, { source: SOURCE, selfIds: [SELF] });
    expect(getActionProposal(f.db, draft.id)).toMatchObject({ status: "rejected" });
    expect(getActionProposal(f.db, other.id)?.status).toBe("proposed");
    expect(inboxDigest(f.db).handled.replied_by_you).toBe(1);
    // 草稿回复的是 09:00:10 的消息；你更早（09:00:05）发的话不算回过它
    const later = f.inboxProposal({ type: "message.reply_draft", event: "a2" });
    ingestInboxEvent(f.db, {
      type: "event", id: "self-0", occurred_at: "2026-10-31T09:00:05.000Z", chat: { key: "chat-a", type: "direct", label: "chat-a-label" },
      thread_key: "", sender: { key: SELF, name: "me" }, is_self: true, text: "在吗", truncated: false, reply_target: { chat: "chat-a" }, hints: {}, url: ""
    }, { source: SOURCE, selfIds: [SELF] });
    expect(getActionProposal(f.db, later.id)?.status).toBe("proposed");
  });

  test("digest api reports the window and counts", async () => {
    const f = await setup();
    const response = await f.call("/api/pi/inbox/digest");
    expect(response.status).toBe(200);
    expect(response.body.digest).toMatchObject({ handled: { ignored: 0, remembered: 0, auto_done: 0, replied_by_you: 0 } });
    expect(Date.parse(response.body.digest.window_start)).toBeLessThan(Date.now());
  });
});
