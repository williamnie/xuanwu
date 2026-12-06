import { describe, expect, test } from "bun:test";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { listSyncOutbox } from "../../db/repositories/imReplyOutbox.ts";
import { autonomyFixture, BASE_URL, type AutonomyFixture } from "../../http/pi/piInboxAutonomy.testFixture.ts";
import { createDeviceToken } from "../../http/app/deviceTokens.ts";
import { createRequestHandler } from "../../http/server.ts";
import { buildSourcePluginSendEnvelope, sendRequestFromEnvelope } from "../../integrations/sourcePlugins/pluginOutbox.ts";
import { writeUserSchedule } from "../contact/userSchedule.ts";
import { checkFactNotice, FACT_NOTICE_DAILY_LIMIT, FACT_NOTICE_SENT_EVENT, sendFactNotice } from "./factNotice.ts";
import { appendMatterEvent, createMatter, linkEntity } from "./matterStore.ts";

// v0.4.0 M3：事实类告知代发。全部为构造数据。
const setup = autonomyFixture("xuanwu-fact-notice-");
const MONDAY_10 = new Date("2026-12-07T10:00:00Z");

async function fixture() {
  const f = await setup();
  writeUserSchedule(f.db, { timezone: "UTC", workdays: [1, 2, 3, 4, 5], work_start: "09:00", work_end: "18:00" });
  return f;
}

function draft(f: AutonomyFixture, text: string, chat = "chat-a") {
  const chatId = f.chats[chat]!;
  const proposal = f.inboxProposal({
    chat, type: "message.reply_draft",
    payload: { source: "demo-im", source_kind: "inbox", origin: "external", inbox_chat_id: chatId, action_mode: "draft_only", draft: text, content: text }
  });
  const matter = createMatter(f.db, { title: "部署进度", originKind: "inbox", now: MONDAY_10 });
  linkEntity(f.db, { matterId: matter.id, entityType: "pi_action_proposal", entityId: proposal.id, role: "draft", now: MONDAY_10 });
  return { proposal, matterId: matter.id };
}

function factEvents(f: AutonomyFixture, kind = FACT_NOTICE_SENT_EVENT) {
  return f.db.sqlite.query<{ payload_json: string }, [string]>("select payload_json from matter_events where kind = ?").all(kind);
}

describe("事实类告知代发", () => {
  test("单聊里的纯事实草稿直接代发：走来源插件 outbox，信封标 deterministic_policy，Matter 记原文", async () => {
    const f = await fixture();
    const { proposal } = draft(f, "已部署到生产，版本 v1.2.3");
    const result = await sendFactNotice(f.db, { proposalId: proposal.id, now: MONDAY_10 });
    expect(result.sent).toBe(true);
    expect(getActionProposal(f.db, proposal.id)?.status).toBe("approved");
    const outbox = listSyncOutbox(f.db, {}).filter((row) => row.operation_kind === "source_plugin_send");
    expect(outbox).toHaveLength(1);
    const envelope = JSON.parse(outbox[0]!.payload_json);
    expect(envelope.authorization.authority).toBe("deterministic_policy");
    expect(envelope.authorization.action_gate_ref).toStartWith("fact_notice:pi_action:");
    expect(envelope.payload).toMatchObject({ text: "已部署到生产，版本 v1.2.3", reply_target: { chat: "chat-a" } });
    expect(JSON.parse(factEvents(f)[0]!.payload_json)).toMatchObject({ text: "已部署到生产，版本 v1.2.3" });
  });

  test("群聊、提问、承诺、道歉、评价一律不发，草稿原样留给主人", async () => {
    const f = await fixture();
    const cases: Array<[string, string, string]> = [
      ["已部署", "group-x", "group_chat"],
      ["部署好了，你看下行吗？", "chat-a", "not_factual"],
      ["明天一定会上线，放心", "chat-a", "not_factual"],
      ["不好意思，晚了点，已部署", "chat-a", "not_factual"],
      ["我觉得这个方案已经可以了", "chat-a", "not_factual"]
    ];
    for (const [text, chat, hold] of cases) {
      const { proposal } = draft(f, text, chat);
      expect(await sendFactNotice(f.db, { proposalId: proposal.id, now: MONDAY_10 })).toEqual({ sent: false, hold: hold as never });
      expect(getActionProposal(f.db, proposal.id)?.status).toBe("proposed");
    }
    expect(listSyncOutbox(f.db, {}).filter((row) => row.operation_kind === "source_plugin_send")).toHaveLength(0);
  });

  test("过期草稿、没挂 Matter 的草稿、下班时间都不发", async () => {
    const f = await fixture();
    const stale = draft(f, "已部署");
    f.db.sqlite.run("update matter_links set stale_at = ?, stale_reason = 'new_message' where entity_id = ?", [MONDAY_10.toISOString(), stale.proposal.id]);
    expect(checkFactNotice(f.db, stale.proposal.id, MONDAY_10)).toEqual({ ok: false, hold: "stale" });
    const loose = f.inboxProposal({ type: "message.reply_draft", payload: { source: "demo-im", source_kind: "inbox", inbox_chat_id: f.chats["chat-a"], draft: "已部署" } });
    expect(checkFactNotice(f.db, loose.id, MONDAY_10)).toEqual({ ok: false, hold: "no_matter" });
    const night = draft(f, "已部署");
    expect(checkFactNotice(f.db, night.proposal.id, new Date("2026-12-07T23:00:00Z"))).toEqual({ ok: false, hold: "off_duty" });
  });

  test(`每天最多 ${FACT_NOTICE_DAILY_LIMIT} 条，第二天重新计数`, async () => {
    const f = await fixture();
    const { matterId, proposal } = draft(f, "已部署");
    for (let i = 0; i < FACT_NOTICE_DAILY_LIMIT; i++) {
      appendMatterEvent(f.db, { matterId, kind: FACT_NOTICE_SENT_EVENT, dedupeKey: `seed:${i}`, now: new Date("2026-12-07T09:30:00Z") });
    }
    expect(checkFactNotice(f.db, proposal.id, MONDAY_10)).toEqual({ ok: false, hold: "daily_limit" });
    expect(checkFactNotice(f.db, proposal.id, new Date("2026-12-08T10:00:00Z")).ok).toBe(true);
  });

  test("outbox 只认带 fact_notice: 前缀的 deterministic_policy；主人点的发送仍是 human_approval", () => {
    const base = { source: "demo-im", replyTarget: { chat: "c" }, text: "已部署", actionId: "a1", actionGateRef: "pi_action:a1", idempotencyKey: "k1" };
    expect(sendRequestFromEnvelope(buildSourcePluginSendEnvelope(base)).ok).toBe(true);
    expect(sendRequestFromEnvelope(buildSourcePluginSendEnvelope({ ...base, factNotice: true })).ok).toBe(true);
    const forged = buildSourcePluginSendEnvelope(base);
    forged.authorization = { ...forged.authorization, authority: "deterministic_policy" };
    expect(sendRequestFromEnvelope(forged)).toMatchObject({ ok: false });
  });

  test("主人纠正一条代发：写强偏好记忆和行为反馈，这个会话以后不再自动代发，别的会话不受影响", async () => {
    const f = await fixture();
    const first = draft(f, "已部署到生产");
    expect((await sendFactNotice(f.db, { proposalId: first.proposal.id, now: MONDAY_10 })).sent).toBe(true);
    const path = `/api/pi/matters/${first.matterId}/fact-notice/correct`;
    expect((await f.call(path, { method: "POST", json: { proposal_id: "nope" } })).status).toBe(404);
    const response = await f.call(path, { method: "POST", json: { proposal_id: first.proposal.id, note: "跟他说话要客气点，别自动发" } });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ ok: true, corrected: true });
    const memory = f.db.sqlite.query<{ content: string; authority: string; scope: string }, []>(
      "select content, authority, scope from pi_memory_items where source_type = 'behavior_feedback'").all();
    expect(memory).toHaveLength(1);
    expect(memory[0]).toMatchObject({ authority: "user_explicit", scope: "inbox_chat" });
    expect(memory[0]!.content).toContain("别自动发");
    expect(f.db.sqlite.query("select signal_kind from pi_behavior_feedback").all()).toEqual([{ signal_kind: "fact_notice_corrected" }]);
    expect((await f.call(path, { method: "POST", json: { proposal_id: first.proposal.id } })).body).toMatchObject({ corrected: false });
    expect(checkFactNotice(f.db, draft(f, "已修好").proposal.id, MONDAY_10)).toEqual({ ok: false, hold: "corrected_chat" });
    expect(checkFactNotice(f.db, draft(f, "已修好", "chat-b").proposal.id, MONDAY_10).ok).toBe(true);
  });

  test("手机令牌走 /api/app/matters/:id/fact-notice/correct 纠正", async () => {
    const f = await fixture();
    const { proposal, matterId } = draft(f, "已部署");
    await sendFactNotice(f.db, { proposalId: proposal.id, now: MONDAY_10 });
    const phone = createDeviceToken(f.db, "phone");
    const handle = createRequestHandler(f.router, "master", { database: f.db });
    const response = await handle(new Request(`${BASE_URL}/api/app/matters/${matterId}/fact-notice/correct`, {
      method: "POST", headers: { authorization: `Bearer ${phone.token}`, "content-type": "application/json" },
      body: JSON.stringify({ proposal_id: proposal.id })
    }));
    expect(response.status).toBe(200);
    expect(factEvents(f, "fact_notice_corrected")).toHaveLength(1);
  });
});
