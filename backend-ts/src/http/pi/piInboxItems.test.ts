import { describe, expect, test } from "bun:test";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { getPiAction, listPiActions } from "../../db/repositories/pi/actions.ts";
import { createAttentionInboxItem, createIntakeRun, getAttentionInboxItem } from "../../db/repositories/intakeRuns.ts";
import { createContextBundle } from "../../db/repositories/contextBundles.ts";
import { listSyncOutbox } from "../../db/repositories/imReplyOutbox.ts";
import { INBOX_AUTONOMY_SUGGESTION_INTENT } from "../../pi/actions/inboxAutonomyRecords.ts";
import { INBOX_PROJECT_BINDING_SUGGESTION_INTENT } from "../../pi/inbox/projectBindingSuggestion.ts";
import { audits, autonomyFixture, MANAGED, SOURCE, type AutonomyFixture } from "./piInboxAutonomy.testFixture.ts";

// TD-5 第 3 节：待我处理里的 Inbox 事项。全部为构造数据。
const setup = autonomyFixture("xuanwu-inbox-items-");

type InboxFeedItem = { key: string; source: string; inbox: Record<string, unknown> };

async function feed(f: AutonomyFixture): Promise<InboxFeedItem[]> {
  const response = await f.call("/api/command-center/inbox?limit=50");
  expect(response.status).toBe(200);
  expect(response.body.complete).toBe(true);
  return response.body.items as InboxFeedItem[];
}

function inboxItems(items: InboxFeedItem[]) {
  return items.filter((item) => item.source === "inbox");
}

function attentionItem(f: AutonomyFixture, input: { kind?: string; intent: string; schema?: Record<string, unknown>; title: string }) {
  const now = new Date();
  const bundle = createContextBundle(f.db, {
    source: SOURCE, created_by: "system", reason: "test", trigger: "continuous", event_refs: [f.ids.a1!],
    window: { from: now.toISOString(), to: now.toISOString() }, source_query: {}
  });
  const run = createIntakeRun(f.db, { bundle_id: bundle.id, skill_id: "inbox.triage.v1", status: "succeeded", input_summary: {} });
  return createAttentionInboxItem(f.db, {
    ...(input.kind ? { kind: input.kind } : {}), source: SOURCE, bundle_id: bundle.id, intake_run_id: run.id,
    title: input.title, summary: input.title, primary_intent: input.intent, suggested_actions: [], confidence: 1,
    evidence_refs: [`external_event:${f.ids.a1}`], schema_item: input.schema ?? {}
  } as never);
}

describe("TD-5 3 inbox source in the command-center inbox", () => {
  test("lists reply drafts, reminders and triage issues with their card data", async () => {
    const f = await setup();
    const draft = f.inboxProposal({ type: "message.reply_draft", event: "a2", summary: "确认 bug" });
    const reminder = f.inboxProposal({ type: "reminder.create" });
    const issue = f.inboxProposal({ type: "issue.create", event: "a2" });
    const items = inboxItems(await feed(f));
    const byKey = new Map(items.map((item) => [item.key, item.inbox]));
    expect(byKey.get(`inbox:proposal:${draft.id}`)).toMatchObject({
      kind: "reply_draft", draft: "好的，收到", purpose: "确认", releasable: false,
      quote: "顺便记个 bug：导出按钮没反应", chat: { label: "chat-a-label", source: SOURCE }
    });
    expect(byKey.get(`inbox:proposal:${reminder.id}`)).toMatchObject({ kind: "reminder", releasable: true, due_at: "2026-11-02T01:00:00.000Z" });
    expect(byKey.get(`inbox:proposal:${issue.id}`)).toMatchObject({ kind: "triage_issue", releasable: true, title: "导出按钮没反应" });
  });

  test("locked-to-ask actions are not releasable: non-triage issues and reply drafts", async () => {
    const f = await setup();
    const issue = f.inboxProposal({
      type: "issue.create",
      payload: { source: SOURCE, source_kind: "inbox", inbox_chat_id: f.chats["chat-a"], title: "直接入队", body: "x", status: "todo", project_id: "demo-project" }
    });
    const item = inboxItems(await feed(f)).find((entry) => entry.key === `inbox:proposal:${issue.id}`);
    expect(item?.inbox.releasable).toBe(false);
  });

  test("handled proposals and non-inbox proposals stay out of the inbox source", async () => {
    const f = await setup();
    const proposal = f.inboxProposal({ type: "reminder.create" });
    expect((await f.call(`/api/pi/action-proposals/${proposal.id}/reject`, { method: "POST", json: {} })).status).toBe(200);
    expect(inboxItems(await feed(f))).toHaveLength(0);
  });

  test("todos and autonomy suggestions get their own cards and leave the generic attention list", async () => {
    const f = await setup();
    const todo = attentionItem(f, { kind: "todo", intent: "todo", title: "交周报", schema: { inbox_chat_id: f.chats["chat-a"], due_at: "2026-11-03" } });
    const suggestion = attentionItem(f, {
      intent: INBOX_AUTONOMY_SUGGESTION_INTENT, title: "以后同类自动？chat-a-label",
      schema: { autonomy_rule_id: 7, action_type: "reminder.create", scope_kind: "chat", streak: 5 }
    });
    const items = await feed(f);
    expect(inboxItems(items).map((item) => item.inbox)).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "todo", attention_item_id: todo.id, due_at: "2026-11-03", chat: expect.objectContaining({ label: "chat-a-label" }) }),
      expect.objectContaining({ kind: "autonomy_suggestion", attention_item_id: suggestion.id, rule_id: 7 })
    ]));
    expect(items.filter((item) => item.source === "attention")).toHaveLength(0);
  });

  test("an open project binding suggestion gets exactly one card of its own and leaves the generic attention list", async () => {
    const f = await setup();
    const suggestion = attentionItem(f, {
      intent: INBOX_PROJECT_BINDING_SUGGESTION_INTENT, title: "把「chat-a-label」绑定到项目 Demo？",
      schema: { inbox_chat_id: f.chats["chat-a"], project_id: "demo-project", project_name: "Demo", confirmations: 3, proposal_ids: [] }
    });
    const items = await feed(f);
    const cards = inboxItems(items).filter((item) => item.inbox?.kind === "project_binding_suggestion");
    expect(cards).toHaveLength(1);
    expect(cards[0]!.inbox).toMatchObject({
      attention_item_id: suggestion.id, project_id: "demo-project", project_name: "Demo",
      title: "把「chat-a-label」绑定到项目 Demo？", chat: expect.objectContaining({ label: "chat-a-label" })
    });
    expect(items.filter((item) => item.source === "attention")).toHaveLength(0);
  });
});

describe("TD-5 3 reply draft send", () => {
  test("send turns the draft into a user-approved reply_send queued on the source plugin outbox", async () => {
    const f = await setup();
    const draft = f.inboxProposal({ type: "message.reply_draft" });
    const response = await f.call(`/api/pi/inbox/proposals/${draft.id}/send`, { method: "POST", json: {} });
    expect(response.status).toBe(200);
    expect(getActionProposal(f.db, draft.id)?.status).toBe("approved");
    const [action] = listPiActions(f.db, {});
    expect(action?.action_type).toBe("message.reply_send");
    expect(getPiAction(f.db, action!.id)?.status).toBe("completed");
    const outbox = listSyncOutbox(f.db, {}).filter((row) => row.operation_kind === "source_plugin_send");
    expect(outbox).toHaveLength(1);
    const envelope = JSON.parse(outbox[0]!.payload_json);
    expect(envelope).toMatchObject({
      connector_id: SOURCE, authorization: { authority: "human_approval", action_gate_ref: `pi_action:${action!.id}` },
      payload: { text: "好的，收到", reply_target: { chat: "chat-a" } }
    });
    expect(audits(f.db, "inbox.reply_send_requested")[0]?.payload_json).toContain("\"edited\":false");
  });

  test("edited content is what gets sent; the reply target always comes from the chat", async () => {
    const f = await setup();
    const draft = f.inboxProposal({
      type: "message.reply_draft",
      payload: {
        source: SOURCE, source_kind: "inbox", inbox_chat_id: f.chats["chat-a"], draft: "好的", purpose: "确认",
        reply_target: { chat: "someone-else" }, auto_reply_enabled: true
      }
    });
    const response = await f.call(`/api/pi/inbox/proposals/${draft.id}/send`, { method: "POST", json: { content: "好的，周五前给你" } });
    expect(response.status).toBe(200);
    const [row] = listSyncOutbox(f.db, {}).filter((entry) => entry.operation_kind === "source_plugin_send");
    expect(JSON.parse(row!.payload_json).payload).toEqual({ reply_target: { chat: "chat-a" }, text: "好的，周五前给你" });
    expect(audits(f.db, "inbox.reply_send_requested")[0]?.payload_json).toContain("\"edited\":true");
  });

  test("rejects empty or oversized content, non-drafts, handled drafts and managed executors", async () => {
    const f = await setup();
    const draft = f.inboxProposal({ type: "message.reply_draft" });
    const send = (json: unknown, headers: Record<string, string> = {}, id = draft.id) =>
      f.call(`/api/pi/inbox/proposals/${id}/send`, { method: "POST", json, headers });
    expect((await send({ content: "   " })).status).toBe(400);
    expect((await send({ content: "长".repeat(2001) })).status).toBe(400);
    expect((await send({}, MANAGED)).status).toBe(403);
    expect((await send({}, {}, f.inboxProposal({ type: "reminder.create" }).id)).status).toBe(400);
    expect((await send({}, {}, "missing")).status).toBe(404);
    expect((await f.call(`/api/pi/action-proposals/${draft.id}/reject`, { method: "POST", json: {} })).status).toBe(200);
    expect((await send({})).status).toBe(409);
    expect(listSyncOutbox(f.db, {}).filter((row) => row.operation_kind === "source_plugin_send")).toHaveLength(0);
  });
});

describe("TD-5 3 todo actions", () => {
  test("complete and dismiss close the todo once, user only", async () => {
    const f = await setup();
    const first = attentionItem(f, { kind: "todo", intent: "todo", title: "交周报" });
    const second = attentionItem(f, { kind: "todo", intent: "todo", title: "订会议室" });
    expect((await f.call(`/api/pi/inbox/todos/${first.id}/complete`, { method: "POST", json: {}, headers: MANAGED })).status).toBe(403);
    expect((await f.call(`/api/pi/inbox/todos/${first.id}/complete`, { method: "POST", json: {} })).body).toEqual({ id: first.id, status: "actioned" });
    expect((await f.call(`/api/pi/inbox/todos/${second.id}/dismiss`, { method: "POST", json: {} })).body).toEqual({ id: second.id, status: "ignored" });
    expect((await f.call(`/api/pi/inbox/todos/${first.id}/dismiss`, { method: "POST", json: {} })).status).toBe(409);
    expect(getAttentionInboxItem(f.db, first.id)?.status).toBe("actioned");
    expect(audits(f.db, "inbox.todo_completed")).toHaveLength(1);
    expect(audits(f.db, "inbox.todo_dismissed")).toHaveLength(1);
    expect(inboxItems(await feed(f))).toHaveLength(0);
    const suggestion = attentionItem(f, { intent: INBOX_AUTONOMY_SUGGESTION_INTENT, title: "以后同类自动？" });
    expect((await f.call(`/api/pi/inbox/todos/${suggestion.id}/complete`, { method: "POST", json: {} })).status).toBe(404);
  });
});
