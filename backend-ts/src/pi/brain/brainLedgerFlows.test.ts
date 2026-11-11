// R2：真实流程跑完后账本里有对应的行。全部为构造数据。
import { expect, test } from "bun:test";
import { autonomyFixture, type AutonomyFixture } from "../../http/pi/piInboxAutonomy.testFixture.ts";
import { runInboxProposalAutonomy, runInboxProposalsAutonomy } from "../../http/pi/piInboxAutonomyExecution.ts";
import { findAutonomyRule } from "../../db/repositories/pi/autonomyRules.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { ingestInboxEvent } from "../inbox/inboxIngest.ts";
import { buildTriageJob } from "../inbox/inboxScheduler.ts";
import { runInboxTriage } from "../inbox/triageRunner.ts";
import { createBrief } from "../briefs/briefs.ts";
import { createPiMemoryTools } from "../memory/memoryTools.ts";
import { useProcessTimeZone } from "../../testing/timeZone.ts";
import { listBrainEvents } from "./brainLedger.ts";

useProcessTimeZone("Asia/Shanghai");
const setup = autonomyFixture("xuanwu-brain-flows-");
const rows = (f: AutonomyFixture) => listBrainEvents(f.db, { limit: 100 }).reverse()
  .map((event) => [event.origin, event.kind, event.subject_ref, event.importance]);

test("分拣落地：一行汇总 + 每个新提案一行", async () => {
  const f = await setup();
  const now = new Date("2026-11-10T02:00:00Z");
  const event = ingestInboxEvent(f.db, {
    type: "event", id: "ledger-1", occurred_at: now.toISOString(),
    chat: { key: "ledger-chat", type: "direct", label: "测试会话" }, thread_key: "",
    sender: { key: "u-carol", name: "测试联系人" }, is_self: false, text: "周五能发版吗？",
    truncated: false, reply_target: {}, hints: {}, url: ""
  }, { source: "test-im", selfIds: [], now });
  if (event.status !== "stored") throw new Error(event.status);
  const output = { summary: "问发版", decisions: [{
    event_refs: [`e${event.eventId}`], conclusion: "reply_draft", reason: "asks", risk: "low", confidence: 0.9,
    purpose: "问周五能否发版", draft: "可以，周五发"
  }] };
  const result = await runInboxTriage(f.db, buildTriageJob(f.db, getInboxChat(f.db, event.inboxChatId)!, now),
    new AbortController().signal, { model: async () => ({ output: JSON.stringify(output) }) });
  expect(result.status).toBe("applied");
  const events = listBrainEvents(f.db, { origin: "inbox_triage" }).reverse();
  expect(events.map((item) => [item.kind, item.importance])).toEqual([["triage_applied", "notice"], ["proposal_created", "needs_owner"]]);
  expect(events[0]!.title).toBe("测试会话：回复草稿 1");
  expect(events[0]!.subject_ref).toBe(`inbox_chat:${event.inboxChatId}`);
  expect(events[1]!.subject_ref).toMatch(/^proposal:/);
});

test("放权：规则为 ask 时不记，改成 auto 后记自动执行", async () => {
  const f = await setup();
  await runInboxProposalsAutonomy(f.context, [f.inboxProposal().id]);
  expect(listBrainEvents(f.db, { origin: "inbox_autonomy" })).toEqual([]);
  const rule = findAutonomyRule(f.db, { action_type: "reminder.create", source: "demo-im", scope_kind: "chat", scope_key: String(f.chats["chat-a"]) })!;
  expect((await f.call(`/api/pi/autonomy/rules/${rule.id}`, { method: "PATCH", json: { mode: "auto" } })).status).toBe(200);
  const proposal = f.inboxProposal({ summary: "交周报提醒" });
  await runInboxProposalsAutonomy(f.context, [proposal.id]);
  expect(listBrainEvents(f.db, { origin: "inbox_autonomy" }).map((item) => [item.kind, item.subject_ref, item.title]))
    .toEqual([["auto_executed", `proposal:${proposal.id}`, "自动执行：交周报提醒"]]);
  // 单个提案的入口（runInboxProposalAutonomy）不经批量入口，不重复记。
  await runInboxProposalAutonomy(f.context, f.inboxProposal().id);
  expect(listBrainEvents(f.db, { origin: "inbox_autonomy" })).toHaveLength(1);
});

test("网页上驳回提案记一行；手机端身份交给手机入口记，这里不重复", async () => {
  const f = await setup();
  const web = f.inboxProposal({ summary: "回张三" });
  expect((await f.call(`/api/pi/action-proposals/${web.id}/reject`, { method: "POST", json: { reason: "不需要" } })).status).toBe(200);
  const mobile = f.inboxProposal({ summary: "回李四" });
  expect((await f.call(`/api/pi/action-proposals/${mobile.id}/reject`, {
    // 手机入口（http/app/appDecisions.ts）调 resolveProposalDecision 时把身份放在 body.actor。
    method: "POST", json: { reason: "不需要", actor: "user:mobile" }
  })).status).toBe(200);
  expect(listBrainEvents(f.db, { origin: "owner_decision" }).map((item) => [item.kind, item.subject_ref, item.title]))
    .toEqual([["rejected", `proposal:${web.id}`, "用户驳回：回张三"]]);
});

test("生成简报记一行", async () => {
  const f = await setup();
  const brief = await createBrief(f.db, { kind: "manual", now: new Date("2026-11-02T02:00:00Z"), write: async () => "没有新的事。" });
  expect(rows(f)).toEqual([["brief", "brief_generated", `brief:${brief.id}`, "info"]]);
});

test("对话里 memory_remember 写入成功记一行，被拒绝的不记", async () => {
  const f = await setup();
  const tool = createPiMemoryTools(f.db, { conversationID: "c1", projectID: "demo-project", source: "runner_chat" })
    .find((item) => item.name === "memory_remember")!;
  const written = await tool.execute("t1", {
    kind: "user_preference", memory_key: "user.reply_style", scope: "global", content: "回复先说结论", user_authorized: true
  }, undefined, undefined, {} as never);
  expect(written.details).toMatchObject({ content: "回复先说结论" });
  await tool.execute("t2", {
    kind: "user_preference", memory_key: "user.token", scope: "global", content: "token=abc123secret", user_authorized: true
  }, undefined, undefined, {} as never);
  const memory = listBrainEvents(f.db, { origin: "memory" });
  expect(memory.map((item) => item.title)).toEqual(["记住：回复先说结论"]);
});
