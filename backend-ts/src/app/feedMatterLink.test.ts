import { expect, test } from "bun:test";
import { createActionProposal } from "../db/repositories/pi/actionProposals.ts";
import { createDeviceToken } from "../http/app/deviceTokens.ts";
import { ingestInboxEvent } from "../pi/inbox/inboxIngest.ts";
import { createMatter, linkEntity } from "../pi/matters/matterStore.ts";
import { deliverMatter } from "../pi/matters/matterTools.ts";
import { insertIssue, insertProject, useTestDatabase } from "../testing/harness.ts";
import { checkAppContract } from "./appContract.ts";
import { setAppPushActive } from "./appPushRecipients.ts";
import { projectAppFeed } from "./feedProjection.ts";

const open = useTestDatabase("feed-matter-link-");

test("projectAppFeed attaches matching matter_id to delivered message and completion reply card", async () => {
  const db = await open();
  insertProject(db);
  const { device } = createDeviceToken(db, "phone");
  db.sqlite.run("update app_devices set push_token = 'fake' where id = ?", [device.id]);
  setAppPushActive(db, true);

  const ingested = ingestInboxEvent(db, {
    type: "event", id: "msg-1", occurred_at: "2026-12-22T03:54:00Z",
    chat: { key: "chat-1", type: "direct", label: "孟浩" }, thread_key: "",
    sender: { key: "menghao", name: "孟浩" }, is_self: false,
    text: "请部署 324cd2d 到 Dev", truncated: false,
    reply_target: { chat: "direct", conversationId: "chat-1" }, hints: {}, url: null
  }, { source: "dingtalk" });
  if (ingested.status !== "stored") throw new Error(ingested.status);

  const issueId = insertIssue(db, {
    title: "部署到 Dev：324cd2d",
    status: "done",
    source_turn_id: `inbox_chat:${ingested.inboxChatId}`,
    source_excerpt: `external_event:${ingested.eventId}`
  });
  const now = new Date("2026-12-22T04:11:12Z");
  const matter = createMatter(db, {
    title: "部署到 Dev：324cd2d",
    originKind: "inbox_proposal",
    originRef: "orig-1",
    projectId: "proj-1",
    status: "in_progress",
    now
  });
  linkEntity(db, { matterId: matter.id, entityType: "issue", entityId: issueId, role: "execution", now });

  deliverMatter(db, {
    matterId: matter.id,
    mode: "push",
    text: "324cd2d 已部署到 Dev，给孟浩的回复草稿已准备好。",
    actor: "pi_main",
    now
  });

  // 即使 proposal 还没被 syncMatterLinks 单独挂到 matter_links，也应按 issue 回溯到同一个 matter_id。
  createActionProposal(db, {
    id: `inbox-completion-reply:issue:${issueId}`,
    origin: "inbox",
    skill_run_id: `completion_reply:issue:${issueId}`,
    source_item_ids: [`inbox_chat:${ingested.inboxChatId}`],
    summary: `告诉对方 #${issueId} 已经做完`,
    evidence_refs: [`external_event:${ingested.eventId}`],
    actions: [{
      type: "message.reply_send",
      summary: `告诉对方 #${issueId} 已经做完`,
      risk: "low",
      requires_approval: true,
      payload: {
        draft: "已合并并部署到 Dev，线上已生效。",
        source: "dingtalk",
        source_kind: "inbox",
        inbox_chat_id: ingested.inboxChatId,
        external_event_id: ingested.eventId
      }
    }]
  });

  const { page } = projectAppFeed(db, new Date("2026-12-22T04:11:25Z"));
  expect(checkAppContract("app.feed_page.v1", page)).toEqual([]);

  const cardItem = page.items.find((item) => item.type === "card" && item.id === `proposal:inbox-completion-reply:issue:${issueId}`);
  const msgItem = page.items.find((item) => item.type === "message" && item.id.startsWith(`contact:matter:delivered:${matter.id}:`) || (item.type === "message" && item.id.startsWith(`contact:app:matter:delivered:${matter.id}:`)));
  expect(cardItem?.type).toBe("card");
  expect(msgItem?.type).toBe("message");
  if (cardItem?.type === "card" && msgItem?.type === "message") {
    expect(cardItem.card.matter_id).toBe(matter.id);
    expect(msgItem.matter_id).toBe(matter.id);
  }
});
