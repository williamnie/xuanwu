import { describe, expect, test } from "bun:test";
import { EventBus } from "../../events/bus.ts";
import { createRouter } from "../../http/router.ts";
import { registerPiInboxItemRoutes } from "../../http/pi/piInboxItemsApi.ts";
import { registerImReplyOutboxRoutes } from "../../http/ingress/imReplyOutboxApi.ts";
import { createActionProposal, getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { createImReplyDraft, getImReplyDraft, approveImReplyDraft } from "../../db/repositories/imReplyOutbox.ts";
import { upsertInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { enqueueInboxReplySend } from "../inbox/inboxReplySend.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { appendMatterEvent, createMatter, draftStaleness, linkEntity, readMatterView } from "./matterStore.ts";
import {
  MATTER_DRAFT_SEND_BLOCKED_EVENT,
  STALE_DRAFT_BLOCK_MESSAGE,
  StaleDraftError,
  assertDraftFreshForSend,
  updateMatterDraft,
  voidMatterDraft
} from "./matterDrafts.ts";

const database = useTestDatabase("matter-drafts-");

function seedReplyProposal(db: Awaited<ReturnType<typeof database>>, id: string, draftText: string) {
  const chat = upsertInboxChat(db, {
    source: "dingtalk",
    chat_key: "cid-1",
    thread_key: "",
    label: "孟浩",
    chat_type: "direct",
    reply_target: { conversation_id: "cid-1" }
  });
  const proposal = createActionProposal(db, {
    id,
    origin: "inbox",
    skill_run_id: `inbox_triage:${id}`,
    source_item_ids: [`inbox_chat:${chat.id}`],
    summary: "给孟浩的回复草稿",
    status: "proposed",
    actions: [{
      id: "reply-1",
      type: "message.reply_draft",
      requires_approval: true,
      risk: "low",
      summary: "给孟浩的回复草稿",
      payload: {
        draft: draftText,
        source: "dingtalk",
        source_kind: "inbox",
        inbox_chat_id: chat.id
      }
    }]
  });
  return { chat, proposal };
}

describe("M1.4 草稿随事实过期拦截、重写与作废（T7）", () => {
  test("事实变化把草稿标为 stale 后，/send 路径拒绝发送并广播即时唤醒，重写清标后允许发送", async () => {
    const db = await database();
    const { proposal } = seedReplyProposal(db, "draft-menghao-1", "还没部署完成，晚点发你");
    const matter = createMatter(db, { title: "合并并部署 Dev 给孟浩", originKind: "inbox" });
    linkEntity(db, { matterId: matter.id, entityType: "pi_action_proposal", entityId: proposal.id, role: "draft" });

    // 部署完成后写入 issue_accepted，同事务自动标 stale
    const ev = appendMatterEvent(db, {
      matterId: matter.id,
      kind: "issue_accepted",
      dedupeKey: "issue_accepted:1216:run-1",
      payload: { result_summary: "已合并到 app-dev 并部署 Dev" },
      needsDecision: true
    });
    expect(ev.staled).toBe(1);
    expect(draftStaleness(db, "pi_action_proposal", proposal.id)).toEqual({ stale: true, reason: "issue_accepted" });

    // 1) HTTP /api/pi/inbox/proposals/:id/send 拦下并返回 409 + 广播唤醒事件
    const bus = new EventBus();
    const published: Array<{ type: string; payload?: string }> = [];
    bus.observe((event) => published.push({ type: event.type, payload: event.payload }));
    const router = createRouter();
    registerPiInboxItemRoutes(router, { database: db, bus });
    const blockedRes = await router.handle(new Request(`http://local/api/pi/inbox/proposals/${proposal.id}/send`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-runner-actor": "user:mobile" },
      body: JSON.stringify({})
    }));
    expect(blockedRes.status).toBe(409);
    expect(await blockedRes.json()).toMatchObject({ message: STALE_DRAFT_BLOCK_MESSAGE });
    expect(published.some((e) => e.type === MATTER_DRAFT_SEND_BLOCKED_EVENT && e.payload?.includes(`"matter_id":${matter.id}`))).toBe(true);

    // 2) 底层 enqueueInboxReplySend 同样拦下
    expect(() => enqueueInboxReplySend(db, { id: "act-1" } as never, {
      proposal_id: proposal.id,
      inbox_chat_id: 1,
      content: "旧文案"
    })).toThrow(StaleDraftError);

    // 3) 主 Pi 调用 updateMatterDraft 重写草稿并清除 stale
    const updated = updateMatterDraft(db, {
      draftId: proposal.id,
      text: "已经部署到 Dev 环境了，你可以验收了"
    });
    expect(updated).toMatchObject({
      entity_type: "pi_action_proposal",
      draft_id: proposal.id,
      matter_id: matter.id,
      cleared_stale: true
    });
    expect(draftStaleness(db, "pi_action_proposal", proposal.id)).toEqual({ stale: false, reason: "" });
    expect(getActionProposal(db, proposal.id)?.actions[0]?.payload.draft).toBe("已经部署到 Dev 环境了，你可以验收了");
    expect(readMatterView(db, matter.id)?.events.some((e) => e.kind === "draft_updated")).toBe(true);

    // 4) 清标后 assertDraftFreshForSend 放行
    expect(() => assertDraftFreshForSend(db, "pi_action_proposal", proposal.id)).not.toThrow();
  });

  test("voidMatterDraft 作废不再需要发送的提案草稿并清标", async () => {
    const db = await database();
    const { proposal } = seedReplyProposal(db, "draft-void-1", "稍后处理");
    const matter = createMatter(db, { title: "重复回复草稿", originKind: "inbox" });
    linkEntity(db, { matterId: matter.id, entityType: "pi_action_proposal", entityId: proposal.id, role: "draft" });
    appendMatterEvent(db, {
      matterId: matter.id,
      kind: "new_message",
      dedupeKey: "new_msg:1",
      needsDecision: true
    });
    expect(draftStaleness(db, "pi_action_proposal", proposal.id).stale).toBe(true);

    const voided = voidMatterDraft(db, { draftId: proposal.id, reason: "小北已在钉钉亲自回复" });
    expect(voided).toMatchObject({ matter_id: matter.id, cleared_stale: true });
    expect(getActionProposal(db, proposal.id)?.status).toBe("rejected");
    expect(draftStaleness(db, "pi_action_proposal", proposal.id).stale).toBe(false);
    expect(readMatterView(db, matter.id)?.events.some((e) => e.kind === "draft_voided")).toBe(true);
  });

  test("im_reply_drafts 路径同样拦截 stale 草稿，并支持重写与作废", async () => {
    const db = await database();
    const draft = createImReplyDraft(db, {
      source: "feishu",
      target_chat_id: "oc_1",
      content: "旧的飞书回复"
    });
    const matter = createMatter(db, { title: "飞书回复跟进", originKind: "inbox" });
    linkEntity(db, { matterId: matter.id, entityType: "im_reply_draft", entityId: draft.id, role: "draft" });
    appendMatterEvent(db, {
      matterId: matter.id,
      kind: "fact_changed",
      dedupeKey: "fact_changed:im:1",
      needsDecision: true
    });

    // 仓储层拦截
    expect(() => approveImReplyDraft(db, draft.id)).toThrow(STALE_DRAFT_BLOCK_MESSAGE);

    // HTTP 路由层拦截并返回 409 + 广播唤醒
    const bus = new EventBus();
    const events: string[] = [];
    bus.observe((e) => events.push(e.type));
    const router = createRouter();
    registerImReplyOutboxRoutes(router, { database: db, bus });
    const res = await router.handle(new Request(`http://local/api/im-reply-drafts/${draft.id}/approve`, { method: "POST" }));
    expect(res.status).toBe(409);
    expect(events).toContain(MATTER_DRAFT_SEND_BLOCKED_EVENT);

    // 重写后可批准
    const updated = updateMatterDraft(db, { draftId: draft.id, text: "已更新的飞书回复" });
    expect(updated).toMatchObject({ entity_type: "im_reply_draft", cleared_stale: true });
    expect(getImReplyDraft(db, draft.id)?.content).toBe("已更新的飞书回复");
    expect(approveImReplyDraft(db, draft.id).draft.status).toBe("approved");

    // 另建一条测试作废
    const draft2 = createImReplyDraft(db, { source: "feishu", target_chat_id: "oc_2", content: "作废测试" });
    linkEntity(db, { matterId: matter.id, entityType: "im_reply_draft", entityId: draft2.id, role: "draft" });
    voidMatterDraft(db, { draftId: draft2.id, reason: "无需再回" });
    expect(getImReplyDraft(db, draft2.id)?.status).toBe("rejected");
  });

  test("提案先挂靠后批准建出 issue 及派生的 im_reply_draft 均归入同一 Matter，不重复建事", async () => {
    const db = await database();
    const { syncMatterLinks } = await import("./matterLinking.ts");
    const { listMatters, matterForEntity } = await import("./matterStore.ts");
    const { updateActionProposalActions, approveActionProposal } = await import("../../db/repositories/pi/actionProposals.ts");
    const { insertIssue, insertProject } = await import("../../testing/harness.ts");
    const now = new Date();
    const at = now.toISOString();
    insertProject(db, "movo-mobile");
    // 1) 未批准的 issue.create 提案先被 syncMatterLinks 聚合成一个 Matter
    createActionProposal(db, {
      id: "prop-pending-1",
      origin: "inbox",
      skill_run_id: "inbox_triage:pending-1",
      source_item_ids: ["inbox_chat:1"],
      summary: "帮孟浩合并部署 Dev",
      status: "proposed",
      actions: [{
        id: "a1", type: "issue.create", requires_approval: true, risk: "low", summary: "建单",
        payload: { project_id: "movo-mobile", title: "合并部署 Dev" }
      }]
    });
    syncMatterLinks(db, { now });
    const matterId = matterForEntity(db, "pi_action_proposal", "prop-pending-1");
    expect(matterId).not.toBeNull();

    // 2) 稍后批准并建出 issue + 派生 im_reply_draft
    const issueId = insertIssue(db, { project_id: "movo-mobile", status: "in_progress", title: "合并部署 Dev" });
    const current = getActionProposal(db, "prop-pending-1")!;
    updateActionProposalActions(db, current.id, [{
      ...current.actions[0]!,
      execution_status: "completed",
      result: { id: issueId }
    }]);
    approveActionProposal(db, current.id, "user");
    const imDraft = createImReplyDraft(db, { source: "dingtalk", issue_id: issueId, target_chat_id: "cid-1", content: "正在处理" });

    // 3) 再次 syncMatterLinks：issue 与 im_reply_draft 必须归到同一个 Matter，不新建重复 Matter
    syncMatterLinks(db, { now: new Date(Date.parse(at) + 1000) });
    expect(matterForEntity(db, "issue", issueId)).toBe(matterId);
    expect(matterForEntity(db, "im_reply_draft", imDraft.id)).toBe(matterId);
    expect(listMatters(db, { open: false })).toHaveLength(1);
  });
});
