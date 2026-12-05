import { describe, expect, test } from "bun:test";
import { createActionProposal, getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { getPiMemoryItem, listPiMemoryItems } from "../../db/repositories/pi/memoryItems.ts";
import { suppressMemory } from "../../db/repositories/pi/memoryHistory.ts";
import { listInboxChatUserRejectedProposals } from "../../db/repositories/inbox/inboxRejectedProposals.ts";
import { upsertInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { createInboxDecision } from "../../db/repositories/inbox/inboxDecisions.ts";
import { resolveProposalDecision } from "../../http/work/attentionDecisionService.ts";
import { registerPiInboxItemRoutes } from "../../http/pi/piInboxItemsApi.ts";
import { createRouter } from "../../http/router.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { supersedeDraftsOnSelfReply } from "../inbox/selfReplySupersede.ts";
import { recordProposalClose } from "../inbox/proposalCloseReason.ts";
import { appendMatterEvent, createMatter, draftStaleness, linkEntity, readMatterView } from "../matters/matterStore.ts";
import { BEHAVIOR_FEEDBACK_SOURCE } from "../memory/memoryPolicy.ts";
import { ruleCorrections } from "../memory/ruleLearnSources.ts";
import {
  recordCardRevisionPreference,
  recordSilentIgnoreFeedback,
  summarizeBehaviorFeedback
} from "./behaviorFeedback.ts";

const openDb = useTestDatabase("behavior-feedback-");

function seedChatAndMessage(db: Awaited<ReturnType<typeof openDb>>, nowIso: string, text = "麻烦同步一下 Dev 部署进度") {
  const chat = upsertInboxChat(db, {
    source: "dingtalk",
    chat_key: "chat-mh",
    chat_type: "direct",
    label: "孟浩",
    reply_target: { conversation_id: "cid-mh" }
  });
  const res = db.sqlite.run(
    `insert into external_events (source, external_id, dedupe_key, event_type, actor, content, inbox_chat_id, sender_key, is_self, inbox_status, occurred_at, received_at)
     values ('dingtalk', ?, ?, 'message', '孟浩', ?, ?, 'u_mh', 0, 'triaged', ?, ?)`,
    [`ext-${Math.random()}`, `dedupe-${Math.random()}`, text, chat.id, nowIso, nowIso]
  );
  return { chat, eventId: Number(res.lastInsertRowid) };
}

function createDraftProposal(
  db: Awaited<ReturnType<typeof openDb>>,
  input: { id: string; chatId: number; eventId: number; draft: string; createdAt: string }
) {
  return createActionProposal(db, {
    id: input.id,
    skill_run_id: `skill-run-${input.id}`,
    origin: "inbox",
    summary: `回复孟浩：${input.draft.slice(0, 20)}`,
    source_item_ids: [`inbox_chat:${input.chatId}`],
    evidence_refs: [`external_event:${input.eventId}`],
    actions: [{
      id: "a1",
      type: "message.reply_draft",
      summary: "发送回复草稿",
      payload: { source_kind: "inbox", inbox_chat_id: input.chatId, draft: input.draft }
    }]
  }, new Date(input.createdAt));
}

describe("M2.4 行为反馈三分法", () => {
  test("类别 1：本人先回自动关草稿卡片，记为玄武慢了并同步 Matter，绝不当负反馈", async () => {
    const db = await openDb();
    const msgAt = "2026-12-05T10:00:00.000Z";
    const cardAt = "2026-12-05T10:02:00.000Z";
    const selfAt = "2026-12-05T10:01:30.000Z";
    const { chat, eventId } = seedChatAndMessage(db, msgAt);
    const proposal = createDraftProposal(db, {
      id: "prop-slow-1",
      chatId: chat.id,
      eventId,
      draft: "还没部署完成，稍等",
      createdAt: cardAt
    });
    const matter = createMatter(db, { title: "同步 Dev 进度", originKind: "inbox_proposal", originRef: proposal.id });
    linkEntity(db, { matterId: matter.id, entityType: "pi_action_proposal", entityId: proposal.id, role: "draft" });
    appendMatterEvent(db, { matterId: matter.id, kind: "fact_changed", dedupeKey: "fact:test:1" });

    const superseded = supersedeDraftsOnSelfReply(db, chat.id, selfAt, { content: "已经部署好了", actor: "小北" });
    expect(superseded).toEqual(["prop-slow-1"]);

    const updated = getActionProposal(db, "prop-slow-1")!;
    expect(updated.status).toBe("rejected");
    expect(updated.resolution).toBe("handled_by_user");

    // 记为玄武慢了（weight=0, xuanwu_slow=1, lag_ms=-30000 表示比卡片还早 30 秒）
    const rows = db.sqlite.query<{ category: string; signal_kind: string; weight: number; xuanwu_slow: number; lag_ms: number }, []>(
      "select category, signal_kind, weight, xuanwu_slow, lag_ms from pi_behavior_feedback"
    ).all();
    expect(rows).toEqual([{
      category: "handled_elsewhere",
      signal_kind: "self_reply_draft",
      weight: 0,
      xuanwu_slow: 1,
      lag_ms: -30_000
    }]);

    // 同步清 Matter 草稿 stale 并留事件
    const detail = readMatterView(db, matter.id)!;
    expect(draftStaleness(db, "pi_action_proposal", proposal.id).stale).toBe(false);
    expect(detail.events.some((e) => e.kind === "handled_elsewhere")).toBe(true);

    // 绝不当负反馈：不进纠正列表，不进规则学习纠正源
    expect(listInboxChatUserRejectedProposals(db, chat.id, 10)).toHaveLength(0);
    expect(ruleCorrections(db, new Date("2026-12-05T12:00:00Z"))).toHaveLength(0);
  });

  test("类别 1 vs 类别 2：丢弃草稿按前后 30 分钟内有无本人回复自动分流", async () => {
    const db = await openDb();
    const now = new Date("2026-12-05T10:10:00.000Z");
    const { chat, eventId: e1 } = seedChatAndMessage(db, "2026-12-05T10:00:00.000Z", "今天上线吗");
    const pWithReply = createDraftProposal(db, {
      id: "prop-discard-replied",
      chatId: chat.id,
      eventId: e1,
      draft: "今天晚上上线",
      createdAt: "2026-12-05T10:03:00.000Z"
    });
    // 本人在 10:04 已经自己回复
    db.sqlite.run(
      `insert into external_events (source, external_id, dedupe_key, event_type, actor, content, inbox_chat_id, sender_key, is_self, inbox_status, occurred_at, received_at)
       values ('dingtalk', 'self-1', 'self-1', 'message', '小北', '明早再上', ?, 'self', 1, 'triaged', '2026-12-05T10:04:00.000Z', '2026-12-05T10:04:00.000Z')`,
      [chat.id]
    );
    const res1 = await resolveProposalDecision({ database: db }, pWithReply.id, "reject", { actor: "user", reason: "discard" });
    expect(res1.resolution).toBe("handled_by_user");

    // 另一个无本人回复的会话丢弃草稿 → 归类为 silent_ignore（弱参考）
    const chat2 = upsertInboxChat(db, { source: "dingtalk", chat_key: "chat-other", chat_type: "direct", label: "同事B" });
    const e2Res = db.sqlite.run(
      `insert into external_events (source, external_id, dedupe_key, event_type, actor, content, inbox_chat_id, sender_key, is_self, inbox_status, occurred_at, received_at)
       values ('dingtalk', 'ext-2', 'dedupe-2', 'message', '同事B', '周末有空聚餐吗', ?, 'u_b', 0, 'triaged', '2026-12-05T10:00:00.000Z', '2026-12-05T10:00:00.000Z')`,
      [chat2.id]
    );
    const pNoReply = createDraftProposal(db, {
      id: "prop-discard-silent",
      chatId: chat2.id,
      eventId: Number(e2Res.lastInsertRowid),
      draft: "周末我看看时间",
      createdAt: "2026-12-05T10:02:00.000Z"
    });
    const res2 = await resolveProposalDecision({ database: db }, pNoReply.id, "reject", { actor: "user", reason: "discard" });
    expect(res2.resolution).toBe("draft_unused");

    const summary = summarizeBehaviorFeedback(db, { now });
    expect(summary.handled_elsewhere.count).toBe(1);
    expect(summary.handled_elsewhere.xuanwu_slow_count).toBe(1);
    expect(summary.silent_ignore.count).toBe(1);
    expect(summary.silent_ignore.total_weight).toBe(0.2);
  });

  test("类别 2：超过 72 小时无跟进且无本人回复的开放提案归档为弱参考忽略，不关卡片", async () => {
    const db = await openDb();
    const oldAt = "2026-12-01T08:00:00.000Z";
    const now = new Date("2026-12-05T10:00:00.000Z");
    const { chat, eventId } = seedChatAndMessage(db, oldAt, "帮我看下这个链接");
    createDraftProposal(db, {
      id: "prop-72h-silent",
      chatId: chat.id,
      eventId,
      draft: "好的我稍后看",
      createdAt: "2026-12-01T08:02:00.000Z"
    });

    const first = recordSilentIgnoreFeedback(db, now);
    expect(first).toBe(1);
    // 幂等：重复扫描不重复写入
    expect(recordSilentIgnoreFeedback(db, now)).toBe(0);
    // 不自动关卡片
    expect(getActionProposal(db, "prop-72h-silent")?.status).toBe("proposed");
    const summary = summarizeBehaviorFeedback(db, { inboxChatId: chat.id, now });
    expect(summary.silent_ignore).toEqual({ count: 1, total_weight: 0.2 });
  });

  test("类别 3：改稿发送、卡片修改指令与显式纠正沉淀为强偏好记忆，并尊重脱敏与遗忘", async () => {
    const db = await openDb();
    const now = new Date("2026-12-05T11:00:00.000Z");
    const { chat, eventId } = seedChatAndMessage(db, "2026-12-05T10:50:00.000Z", "接口文档发我一下");

    // 1. 通过真实 HTTP 路由改稿发送
    const proposal = createDraftProposal(db, {
      id: "prop-edit-send",
      chatId: chat.id,
      eventId,
      draft: "好的，我马上去整理接口文档发给你。",
      createdAt: "2026-12-05T10:52:00.000Z"
    });
    const router = createRouter();
    registerPiInboxItemRoutes(router, { database: db });
    const resp = await router.handle(new Request("http://internal/api/pi/inbox/proposals/prop-edit-send/send", {
      method: "POST",
      headers: { "content-type": "application/json", "x-runner-actor": "user:xiaobei" },
      body: JSON.stringify({ content: "文档在飞书知识库直接看就行，链接我刚贴在群公告里了" })
    }));
    expect(resp.status).toBe(200);

    // 2. 卡片修改指令沉淀强偏好记忆（且重复指令只增加 occurrence_count 不重复建行）
    const p2 = createDraftProposal(db, {
      id: "prop-revise-1",
      chatId: chat.id,
      eventId,
      draft: "好的收到，我稍后处理",
      createdAt: "2026-12-05T10:55:00.000Z"
    });
    const fb1 = recordCardRevisionPreference(db, {
      proposal: p2,
      instruction: "给孟浩回复不要客套，直接给结论和时间点",
      actor: "user:mobile",
      now
    });
    expect(fb1?.memory_id).toBeTruthy();
    const mem1 = getPiMemoryItem(db, fb1!.memory_id)!;
    expect(mem1.authority).toBe("user_explicit");
    expect(mem1.memory_type).toBe("user");
    expect(mem1.source_type).toBe(BEHAVIOR_FEEDBACK_SOURCE);
    expect(mem1.scope).toBe("inbox_chat");
    expect(mem1.scope_id).toBe(String(chat.id));

    // 含密钥的指令绝不写入记忆
    const fbSecret = recordCardRevisionPreference(db, {
      proposal: p2,
      instruction: "把 api_key=sk-secret-1234567890abcdef 发给他",
      actor: "user:mobile",
      now
    });
    expect(fbSecret?.memory_id).toBe("");

    // 用户显式遗忘该记忆后，同类指令不会再重写
    suppressMemory(db, mem1, "forgotten");
    const p3 = createDraftProposal(db, {
      id: "prop-revise-2",
      chatId: chat.id,
      eventId,
      draft: "好的收到",
      createdAt: "2026-12-05T10:56:00.000Z"
    });
    const fbAfterForget = recordCardRevisionPreference(db, {
      proposal: p3,
      instruction: "给孟浩回复不要客套，直接给结论和时间点",
      actor: "user:mobile",
      now
    });
    expect(fbAfterForget?.memory_id).toBe("");

    // 3. 提案显式纠正（带说明的 ignore）沉淀 workflow 强偏好记忆
    const decision = createInboxDecision(db, {
      triage_run_id: 1,
      inbox_chat_id: chat.id,
      event_ids: [eventId],
      conclusion: "triage_issue",
      project_id: "proj-a",
      proposal_id: "prop-correct-1",
      reason: "需要跟进"
    });
    const p4 = createDraftProposal(db, {
      id: "prop-correct-1",
      chatId: chat.id,
      eventId,
      draft: "建工单",
      createdAt: "2026-12-05T10:57:00.000Z"
    });
    recordProposalClose(db, p4, { code: "ignore", note: "周报提醒类消息直接忽略不用建任务", project_id: "", work_id: "" }, "user:web", now);

    const feedbackMemories = listPiMemoryItems(db).filter((m) => m.source_type === BEHAVIOR_FEEDBACK_SOURCE);
    expect(feedbackMemories.length).toBe(3); // 改稿发送 + 卡片修改 + 显式纠正
    expect(feedbackMemories.every((m) => m.authority === "user_explicit" && m.memory_type === "user")).toBe(true);

    const summary = summarizeBehaviorFeedback(db, { inboxChatId: chat.id, now });
    expect(summary.explicit_preference.count).toBeGreaterThanOrEqual(4);
    expect(summary.explicit_preference.memory_written_count).toBe(3);
  });
});
