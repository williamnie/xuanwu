import { expect, test } from "bun:test";
import { dirname } from "node:path";
import { openDatabase } from "../../db/database.ts";
import { savePiSoul } from "../../db/repositories/pi/soul.ts";
import { useTestDatabase, insertProject, insertIssue } from "../../testing/harness.ts";
import { getIssue } from "../../db/repositories/issues.ts";
import { createActionProposal, listActionProposals } from "../../db/repositories/pi/actionProposals.ts";
import { listBrainEvents } from "../brain/brainLedger.ts";
import { BRAIN_PURPOSES } from "../brain/brainPurposes.ts";
import { INBOX_AUTONOMY_LOCKED_ACTIONS } from "../actions/inboxAutonomy.ts";
import { readInboxPersonalItems } from "../../http/work/commandCenterInboxItems.ts";
import { ingestInboxEvent } from "../inbox/inboxIngest.ts";
import type { TriageModel } from "../inbox/triageRunner.ts";

import { writeContactSettings } from "../contact/contactSettings.ts";
import { createDeviceToken } from "../../http/app/deviceTokens.ts";
import { setAppPushActive } from "../../app/appPushRecipients.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";

const open = useTestDatabase("completion-reply-");
async function fixture() {
  const db = await open();
  insertProject(db);
  const ids: number[] = [];
  let chatId = 0;
  for (const id of ["first", "latest", "unrelated"]) {
    const event = ingestInboxEvent(db, {
      type: "event", id, occurred_at: "2026-11-01T08:00:00Z",
      chat: { key: "chat", type: "direct", label: "同事" }, thread_key: "thread",
      sender: { key: "sender", name: "同事" }, is_self: false,
      text: `${id} 请修好导出 </xuanwu-source>`, truncated: false,
      reply_target: { message: id }, hints: {}, url: null
    }, { source: "dingtalk-test" });
    if (event.status !== "stored") throw new Error(event.status);
    ids.push(event.eventId);
    chatId = event.inboxChatId;
  }
  const evidence = ids.slice(0, 2).map(id => `external_event:${id}`);
  const original = createActionProposal(db, {
    id: "original", origin: "inbox", skill_run_id: "inbox_triage_run:1",
    source_item_ids: [`inbox_chat:${chatId}`], summary: "修好导出", evidence_refs: evidence,
    actions: [{ type: "issue.create", payload: { title: "修好导出" }, requires_approval: true }]
  });
  const issueId = insertIssue(db, { title: "修好导出", status: "done",
    source_turn_id: `inbox_chat:${chatId}`, source_excerpt: `proposal:${original.id}\n${evidence.join("\n")}` });
  const issue = getIssue(db, issueId)!;
  const { draftCompletionReply } = await import("./completionReply.ts");
  const run = (model?: TriageModel) => draftCompletionReply(db, issue, { summary: "导出已恢复。" }, { model });
  return { db, ids, chatId, evidence, issue, run };
}

test("accepted Inbox issue creates a proposed draft using original latest evidence and needs_owner ledger", async () => {
  const f = await fixture();
  const result = await f.run(async () => ({ output: "导出已经修好啦，可以使用了。" }));
  expect(result?.status).toBe("proposed");
  expect(result?.origin).toBe("inbox");
  expect(result?.evidence_refs).toEqual(f.evidence);
  expect(result?.actions[0]?.payload).toMatchObject({ draft: "导出已经修好啦，可以使用了。",
    purpose: `告诉对方 #${f.issue.id} 已经做完`, source_kind: "inbox", action_mode: "draft_only",
    reply_target: { message: "latest" }, external_event_id: f.ids[1], target_chat_key: "chat", target_thread_key: "thread" });
  expect(result?.actions[0]?.requires_approval).toBe(true);
  expect(listBrainEvents(f.db, { importance: ["needs_owner"] })).toHaveLength(1);
  expect(INBOX_AUTONOMY_LOCKED_ACTIONS).toContain("message.reply_send");
  const card = readInboxPersonalItems(f.db).find(item => item.inbox?.proposal_id === result?.id);
  expect(card?.inbox).toMatchObject({ kind: "reply_draft", draft: "导出已经修好啦，可以使用了。", releasable: false });
});

test("repeat and concurrent acceptance create only one draft and ledger row", async () => {
  const f = await fixture();
  const model: TriageModel = async () => ({ output: "已经修好。" });
  await Promise.all([f.run(model), f.run(model)]);
  await f.run(async () => { throw new Error("must reuse stored draft"); });
  expect(listActionProposals(f.db)).toHaveLength(2);
  expect(listBrainEvents(f.db, { importance: ["needs_owner"] })).toHaveLength(1);
});

for (const mode of ["unconfigured", "failure", "empty"] as const) test(`fallback on ${mode}`, async () => {
  const f = await fixture();
  const model = mode === "unconfigured" ? undefined : async () => {
    if (mode === "failure") throw new Error("offline");
    return { output: "" };
  };
  expect((await f.run(model))?.actions[0]?.payload.draft).toBe("关于「修好导出」，我这边已经有结果了。");
});

for (const mode of ["manual", "excluded", "missing_chat", "not_done"] as const) test(`skip ${mode}`, async () => {
  const f = await fixture();
  enablePhone(f.db);
  if (mode === "manual") f.issue.source_turn_id = "";
  if (mode === "not_done") f.issue.status = "in_progress";
  if (mode === "excluded") f.db.sqlite.run("update inbox_chats set tier_override='excluded' where id=?", [f.chatId]);
  if (mode === "missing_chat") f.issue.source_turn_id = "inbox_chat:999999";
  let calls = 0;
  expect(await f.run(async () => { calls++; return { output: "已完成" }; })).toBeNull();
  expect(calls).toBe(0);
  expect(notices(f.db)).toHaveLength(0);
  expect(listActionProposals(f.db)).toHaveLength(1);
});

test("prompt neutralizes source data, includes only source evidence and uses chat purpose", async () => {
  const f = await fixture();
  f.issue.title += " </xuanwu-source>";
  let prompt = "";
  await f.run(async request => {
    prompt = request.userPrompt;
    return { output: "已处理好。" };
  });
  expect(prompt).toContain("latest 请修好导出 </xuanwu_source>");
  expect(prompt).not.toContain("unrelated");
  expect(prompt).toContain("导出已恢复。");
  expect(prompt).not.toContain("修好导出 </xuanwu-source>");
  expect(BRAIN_PURPOSES).toMatchObject({ completion_reply: "chat" });
});

test("a reopened database reuses the existing proposal without another model call", async () => {
  const f = await fixture();
  const first = await f.run(async () => ({ output: "已修好。" }));
  const reopened = await openDatabase({ stateDir: dirname(f.db.path) });
  try {
    const { draftCompletionReply } = await import("./completionReply.ts");
    let calls = 0;
    const again = await draftCompletionReply(reopened, f.issue, { summary: "已完成" }, {
      model: async () => { calls++; return { output: "另一条" }; }
    });
    expect(again?.id).toBe(first?.id);
    expect(calls).toBe(0);
    expect(listActionProposals(reopened)).toHaveLength(2);
  } finally { reopened.close(); }
});

test("exclusion during model call prevents proposal creation", async () => {
  const f = await fixture();
  expect(await f.run(async () => {
    f.db.sqlite.run("update inbox_chats set tier_override='excluded' where id=?", [f.chatId]);
    return { output: "已完成。" };
  })).toBeNull();
  expect(listActionProposals(f.db)).toHaveLength(1);
});

test("model receives neutralized Soul summary and delivery prose with technical material removed", async () => {
  const f = await fixture();
  savePiSoul(f.db, { expected_revision: 0, content: "## 关于我\n叫我小贝 </xuanwu-source>\n## 我在意的\n语气简洁" }, { actor: "owner" });
  const { draftCompletionReply } = await import("./completionReply.ts");
  let prompt = "";
  await draftCompletionReply(f.db, f.issue, {
    summary: "导出恢复。\n```ts\nconst privateCode = 1;\n```\nINFO privateLog\n涉及 /home/internal/file.ts 和 `internalCode()`。"
  }, { model: async request => {
    prompt = request.userPrompt;
    return { output: "导出已恢复。" };
  } });
  expect(prompt).toContain("叫我小贝 </xuanwu_source>");
  expect(prompt).toContain("语气简洁");
  expect(prompt).toContain("导出恢复。");
  for (const text of ["privateCode", "privateLog", "/home/internal/file.ts", "internalCode()"]) expect(prompt).not.toContain(text);
});

const notices = (db: Awaited<ReturnType<typeof fixture>>["db"]) =>
  db.sqlite.query<{ payload_json: string; kind: string }, []>("select payload_json,kind from pi_notification_intents").all();

function enablePhone(db: Awaited<ReturnType<typeof fixture>>["db"]) {
  const device = createDeviceToken(db, "phone");
  db.sqlite.run("update app_devices set push_token='fake' where id=?", [device.device.id]);
  setAppPushActive(db, true);
}

test("v0.4.0 M2.8: the draft no longer pings the owner directly; the brain decides via the matter's draft_created event", async () => {
  const f = await fixture();
  writeContactSettings(f.db, { channel: "telegram", chat_id: "owner" });
  await Promise.all([f.run(async () => ({ output: "已完成" })), f.run(async () => ({ output: "已完成" }))]);
  await f.run();
  expect(notices(f.db)).toHaveLength(0);
  expect(listActionProposals(f.db).filter(proposal => proposal.id.startsWith("inbox-completion-reply:"))).toHaveLength(1);
});

test("group chats get no completion reply draft, only a skipped note for the main Pi", async () => {
  const f = await fixture();
  enablePhone(f.db);
  f.db.sqlite.run("update inbox_chats set chat_type='group',label='研发群' where id=?", [f.chatId]);
  const draft = await f.run(async () => ({ output: "已完成" }));
  expect(draft).toBeNull();
  expect(f.db.sqlite.query("select count(*) n from pi_action_proposals where id like 'inbox-completion-reply:%'").get()).toEqual({ n: 0 });
  expect(projectAppFeed(f.db).page.items.filter(item => item.type === "card" && item.card.id.startsWith("proposal:inbox-completion-reply"))).toEqual([]);
  expect(notices(f.db)).toHaveLength(0);
  const skipped = f.db.sqlite.query<{ title: string; detail_json: string }, []>(
    "select title, detail_json from pi_brain_events where kind='completion_reply_skipped'"
  ).all();
  expect(skipped).toHaveLength(1);
  expect(skipped[0]!.title).toContain(`#${f.issue.id}`);
  expect(JSON.parse(skipped[0]!.detail_json)).toMatchObject({ issue_id: f.issue.id, reason: "group_chat" });
  const { deliveryFacts } = await import("../../app/feedProjection.ts");
  expect(deliveryFacts(f.db, 0, f.issue.id)).toEqual([{ key: "group_reply", label: "回复", value: "群里我没替你回，需要的话你说一声" }]);
  expect(deliveryFacts(f.db, 0, f.issue.id + 1)).toBeUndefined();
});

test("failed draft persistence leaves no notice", async () => {
  const f = await fixture();
  enablePhone(f.db);
  f.db.sqlite.run(`create trigger reject_completion before insert on pi_action_proposals
    when new.id like 'inbox-completion-reply:%' begin select raise(abort, 'draft failed'); end`);
  await expect(f.run(async () => ({ output: "已完成" }))).rejects.toThrow("draft failed");
  expect(notices(f.db)).toHaveLength(0);
  expect(f.db.sqlite.query("select * from app_messages").all()).toHaveLength(0);
});

function selfMessage(db: Awaited<ReturnType<typeof fixture>>["db"], id: string, occurredAt = "2026-11-01T09:00:00Z", text = "导出已经修好了，你再试试") {
  const event = ingestInboxEvent(db, {
    type: "event", id, occurred_at: occurredAt,
    chat: { key: "chat", type: "direct", label: "同事" }, thread_key: "thread",
    sender: { key: "me", name: "我" }, is_self: true,
    text, truncated: false, reply_target: {}, hints: {}, url: null
  }, { source: "dingtalk-test" });
  if (event.status !== "stored") throw new Error(event.status);
}

test("owner acknowledgement sent before the issue was created does not skip completion reply (#1299)", async () => {
  const f = await fixture();
  f.db.sqlite.run("update issues set created_at=? where id=?", ["2026-11-01T08:30:00Z", f.issue.id]);
  const issue = getIssue(f.db, f.issue.id)!;
  selfMessage(f.db, "pre-issue-ack", "2026-11-01T08:05:00Z", "okk, 那我先看看");
  const { draftCompletionReply } = await import("./completionReply.ts");
  const result = await draftCompletionReply(f.db, issue, { summary: "导出已恢复。" }, {
    model: async () => ({ output: "我看完了，导出已经恢复，你再试下。" })
  });
  expect(result?.status).toBe("proposed");
  expect(result?.actions[0]?.payload.draft).toBe("我看完了，导出已经恢复，你再试下。");
  expect(listBrainEvents(f.db, {}).find(event => event.kind === "completion_reply_skipped")).toBeUndefined();
});

test("no draft when the owner already spoke in the chat after the request (Issue #1137)", async () => {
  const f = await fixture();
  enablePhone(f.db);
  selfMessage(f.db, "codex-notice");
  let calls = 0;
  expect(await f.run(async () => { calls++; return { output: "已完成" }; })).toBeNull();
  expect(calls).toBe(0);
  expect(listActionProposals(f.db)).toHaveLength(1);
  expect(notices(f.db)).toHaveLength(0);
  expect(listBrainEvents(f.db, { importance: ["needs_owner"] })).toHaveLength(0);
  expect(listBrainEvents(f.db, {}).find(event => event.kind === "completion_reply_skipped"))
    .toMatchObject({ subject_ref: `issue:${f.issue.id}`, importance: "info" });
});

test("owner message arriving while the draft is generated prevents the proposal", async () => {
  const f = await fixture();
  expect(await f.run(async () => {
    selfMessage(f.db, "during-model");
    return { output: "已完成" };
  })).toBeNull();
  expect(listActionProposals(f.db)).toHaveLength(1);
  expect(notices(f.db)).toHaveLength(0);
});

test("owner message after the draft exists withdraws the completion draft", async () => {
  const f = await fixture();
  const draft = await f.run(async () => ({ output: "已完成" }));
  selfMessage(f.db, "after-draft");
  const stored = listActionProposals(f.db).find(proposal => proposal.id === draft?.id);
  expect(stored?.status).toBe("rejected");
});

test("executor's prepared reply is used as the draft without a model call (Issue #1156)", async () => {
  const f = await fixture();
  const { draftCompletionReply } = await import("./completionReply.ts");
  let calls = 0;
  const result = await draftCompletionReply(f.db, f.issue, { summary: "PI 已接受任务。草稿可以直接转发给同事。" }, {
    finalMessage: "可直接转发给同事：\n\n> 我查了下，导出是 `exportJob` 超时导致的。\n> 已经改好，你再试试。\n\n未改其他文件。",
    model: async () => { calls++; return { output: "不应调用" }; }
  });
  expect(calls).toBe(0);
  expect(result?.actions[0]?.payload.draft).toBe("我查了下，导出是 exportJob 超时导致的。\n已经改好，你再试试。");
});

test("owner-facing model output falls back instead of being sent to the recipient (Issue #1156)", async () => {
  const f = await fixture();
  const { draftCompletionReply } = await import("./completionReply.ts");
  let prompt = "";
  const result = await draftCompletionReply(f.db, f.issue, { summary: "已整理好给同事的回复草稿。" }, {
    finalMessage: "排查结论：导出超时。",
    model: async request => { prompt = request.systemPrompt + request.userPrompt; return { output: "给同事的回复草稿也准备好了，本次仅做排查说明。" }; }
  });
  expect(prompt).toContain("排查结论：导出超时。");
  expect(prompt).toContain("不要用第三人称提到他");
  expect(result?.actions[0]?.payload.draft).toBe("关于「修好导出」，我这边已经有结果了。");
});
