import { describe, expect, test } from "bun:test";
import { createActionProposal, getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { listInboxChatUserRejectedProposals } from "../../db/repositories/inbox/inboxRejectedProposals.ts";
import { upsertInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { supersedeDraftsOnSelfReply } from "../inbox/selfReplySupersede.ts";
import { appendMatterEvent, createMatter, draftStaleness, linkEntity, readMatterView } from "../matters/matterStore.ts";
import { ruleCorrections } from "../memory/ruleLearnSources.ts";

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

});

test("卡片冒出来前本人已在原会话回过：交给桌宠的卡片标出「你已回过」", async () => {
  const { selfReplyFacts } = await import("../../app/feedProjection.ts");
  const db = await openDb();
  const msgAt = "2026-12-05T10:00:00.000Z";
  const { chat, eventId } = seedChatAndMessage(db, msgAt);
  const proposal = createDraftProposal(db, { id: "prop-facts-1", chatId: chat.id, eventId, draft: "我去查下", createdAt: "2026-12-05T10:02:00.000Z" });
  expect(selfReplyFacts(db, proposal)).toBeUndefined();
  db.sqlite.run(
    `insert into external_events (source, external_id, dedupe_key, event_type, actor, content, inbox_chat_id, sender_key, is_self, inbox_status, occurred_at, received_at)
     values ('dingtalk', 'ext-self-facts', 'dedupe-self-facts', 'message', '小北', '好的  我看看', ?, 'u_me', 1, 'triaged', ?, ?)`,
    [chat.id, "2026-12-05T10:01:00.000Z", "2026-12-05T10:01:00.000Z"]
  );
  expect(selfReplyFacts(db, proposal)).toEqual([{ key: "you_replied", label: "你已回过", value: "好的 我看看" }]);
});
