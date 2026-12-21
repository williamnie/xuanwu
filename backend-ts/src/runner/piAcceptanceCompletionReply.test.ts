import { expect, test } from "bun:test";
import { acceptThroughBrain } from "./piAcceptanceApplicationTestFixtures.ts";
import { fixture, completedIssue, decision } from "./piAcceptanceApplicationTestFixtures.ts";
import { applyPiAcceptanceDecision } from "./piAcceptanceApplication.ts";
import { buildIssueCompletionCard } from "../domain/acceptance/completionCard.ts";
import { createActionProposal, listActionProposals } from "../db/repositories/pi/actionProposals.ts";
import { createExternalEvent } from "../db/repositories/externalEvents.ts";
import { upsertInboxChat } from "../db/repositories/inbox/inboxChats.ts";
import { setExternalEventInboxFields } from "../db/repositories/inbox/inboxEvents.ts";

import { writeContactSettings } from "../pi/contact/contactSettings.ts";
import { matterForEntity, readMatterView } from "../pi/matters/matterStore.ts";

for (const storageFailure of [false, true]) test(`acceptance drafts once and recovers a partial write (${storageFailure})`, async () => {
  const db = await fixture();
  writeContactSettings(db, { channel: "telegram", chat_id: "owner" });
  const notices = () => db.sqlite.query("select * from pi_notification_intents where kind='pi_user_notice'").all();
  const issue = completedIssue(db, "导出修复");
  const chat = upsertInboxChat(db, { source: "dingtalk-test", chat_key: "chat" });
  const event = createExternalEvent(db, { source: chat.source, dedupe_key: "message-1", content: "请修好导出", raw_json: { reply_target: { chat: "chat" } } });
  setExternalEventInboxFields(db, event.id, { inbox_chat_id: chat.id, sender_key: "sender", is_self: false, inbox_status: "covered" });
  createActionProposal(db, { id: "source", origin: "inbox", skill_run_id: "triage:1", summary: issue.title,
    source_item_ids: [`inbox_chat:${chat.id}`], evidence_refs: [`external_event:${event.id}`],
    actions: [{ type: "issue.create", payload: { title: issue.title } }] });
  db.sqlite.run("update issues set source_turn_id=?, source_excerpt=? where id=?", [`inbox_chat:${chat.id}`, "proposal:source", issue.id]);
  const card = await buildIssueCompletionCard(db, issue.id);
  if (storageFailure) {
    db.sqlite.run("create trigger fail_completion_reply before insert on pi_action_proposals begin select raise(abort, 'draft storage unavailable'); end");
    await expect(acceptThroughBrain({ database: db }, card, decision("accept"))).rejects.toThrow("draft storage unavailable");
    expect(notices()).toHaveLength(0);
    db.sqlite.run("drop trigger fail_completion_reply");
  }
  expect((await acceptThroughBrain({ database: db }, card, decision("accept"))).status).toBe("done");
  await acceptThroughBrain({ database: db }, card, decision("accept"));
  const drafts = listActionProposals(db).filter(p => p.actions[0]?.type === "message.reply_draft");
  expect(drafts).toHaveLength(1);
  expect(drafts[0]?.status).toBe("proposed");
  // v0.4.0 T5 / M2.8：issue 在事项里时不直接推送，验收结论和新草稿都交给大脑（回复卡在大脑点头、issue 完成时才建）。
  // 这里大脑回合没有做决定（兜底放行），没看过预起草，所以仍写 draft_created 唤醒大脑问主人要不要发。
  expect(notices()).toHaveLength(0);
  const matterId = matterForEntity(db, "issue", issue.id)!;
  expect(matterForEntity(db, "pi_action_proposal", drafts[0]!.id)).toBe(matterId);
  expect(readMatterView(db, matterId)!.events.map((event) => event.kind)).toEqual(expect.arrayContaining(["issue_accepted", "draft_created"]));
});
