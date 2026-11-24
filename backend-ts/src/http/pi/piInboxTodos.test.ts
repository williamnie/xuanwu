import { describe, expect, test } from "bun:test";
import { createAttentionInboxItem, createIntakeRun } from "../../db/repositories/intakeRuns.ts";
import { createContextBundle } from "../../db/repositories/contextBundles.ts";
import { checkAppContract } from "../../app/appContract.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { closeChatItems } from "../../pi/inbox/replyClose.ts";
import { autonomyFixture, SOURCE, type AutonomyFixture } from "./piInboxAutonomy.testFixture.ts";

// 待办列表、重新打开、「记成待办」真的建待办。全部为构造数据。
const setup = autonomyFixture("xuanwu-inbox-todos-");

function todo(f: AutonomyFixture, title: string, chat = "chat-a") {
  const bundle = createContextBundle(f.db, {
    source: SOURCE, created_by: "system", reason: "test", trigger: "continuous", event_refs: [f.ids.a1!],
    window: { from: "2026-11-01T00:00:00.000Z", to: "2026-11-01T00:00:00.000Z" }
  });
  const run = createIntakeRun(f.db, { bundle_id: bundle.id, skill_id: "test", status: "succeeded" });
  return createAttentionInboxItem(f.db, {
    kind: "todo", source: SOURCE, bundle_id: bundle.id, intake_run_id: run.id, title, summary: title,
    primary_intent: "todo", suggested_actions: ["todo"], confidence: 0.9, evidence_refs: [`external_event:${f.ids.a1}`],
    schema_item: { inbox_chat_id: f.chats[chat], due_at: "" }
  }).id;
}

function todoCards(f: AutonomyFixture) {
  return projectAppFeed(f.db).page.items.filter(item => item.type === "card" && item.card.label === "要你定 · 待办");
}

describe("todo list", () => {
  test("lists open todos and closed ones with who closed them", async () => {
    const f = await setup();
    const open = todo(f, "给琳准备测试账号");
    const mine = todo(f, "发公告");
    const byReply = todo(f, "确认上线时间");
    expect((await f.call(`/api/pi/inbox/todos/${mine}/complete`, { method: "POST" })).status).toBe(200);
    closeChatItems(f.db, f.chats["chat-a"]!, [`todo:${byReply}`], { actor: "pi", why: "你已经回复了", by: "reply" });

    const list = await f.call("/api/pi/inbox/todos");
    expect(list.status).toBe(200);
    expect(checkAppContract("app.todo_list.v1", list.body)).toEqual([]);
    expect(list.body.open.map((item: { id: number }) => item.id)).toEqual([open]);
    expect(list.body.open[0].chat).toMatchObject({ id: f.chats["chat-a"] });
    const closed = Object.fromEntries(list.body.closed.map((item: { id: number }) => [item.id, item]));
    expect(closed[mine]).toMatchObject({ status: "done", closed_by: "you" });
    expect(closed[byReply]).toMatchObject({ status: "done", closed_by: "reply", closed_why: "你已经回复了" });
  });

  test("reopening puts the card back in the feed; reopening an open todo is refused", async () => {
    const f = await setup();
    const id = todo(f, "发公告");
    expect((await f.call(`/api/pi/inbox/todos/${id}/dismiss`, { method: "POST" })).status).toBe(200);
    expect(todoCards(f)).toHaveLength(0);
    const reopened = await f.call(`/api/pi/inbox/todos/${id}/reopen`, { method: "POST" });
    expect(reopened.status).toBe(200);
    expect(reopened.body).toMatchObject({ id, status: "open", closed_at: null });
    expect(todoCards(f)).toHaveLength(1);
    expect((await f.call(`/api/pi/inbox/todos/${id}/reopen`, { method: "POST" })).status).toBe(409);
  });

  test("app routes list, complete and reopen", async () => {
    const f = await setup();
    const id = todo(f, "发公告");
    expect((await f.call(`/api/app/todos/${id}/complete`, { method: "POST" })).body).toMatchObject({ status: "done", closed_by: "you" });
    const list = await f.call("/api/app/todos?days=7");
    expect(checkAppContract("app.todo_list.v1", list.body)).toEqual([]);
    expect(list.body).toMatchObject({ open: [], closed_days: 7 });
    expect((await f.call(`/api/app/todos/${id}/reopen`, { method: "POST" })).body).toMatchObject({ status: "open" });
    expect((await f.call(`/api/app/todos/${id}/dismiss`, { method: "POST" })).body).toMatchObject({ status: "dismissed" });
    expect((await f.call(`/api/app/todos/${id}/complete`, { method: "POST" })).status).toBe(409);
    expect((await f.call("/api/app/todos/999/reopen", { method: "POST" })).status).toBe(404);
  });
});

describe("记成待办", () => {
  test("closing a proposal as todo creates a real todo once", async () => {
    const f = await setup();
    const proposal = f.inboxProposal({ type: "issue.create", event: "a2" });
    expect((await f.call(`/api/pi/action-proposals/${proposal.id}/reject`, { method: "POST", json: { reason_code: "todo" } })).status).toBe(200);
    const list = (await f.call("/api/pi/inbox/todos")).body;
    expect(list.open).toHaveLength(1);
    expect(list.open[0]).toMatchObject({ title: "导出按钮没反应", status: "open", chat: { id: f.chats["chat-a"] } });
    expect(todoCards(f)).toHaveLength(1);
    // 同一提案再关一次（已关）不会再建。
    await f.call(`/api/pi/action-proposals/${proposal.id}/reject`, { method: "POST", json: { reason_code: "todo" } });
    expect((await f.call("/api/pi/inbox/todos")).body.open).toHaveLength(1);
  });

  test("other close reasons do not create a todo", async () => {
    const f = await setup();
    const proposal = f.inboxProposal({ type: "issue.create", event: "a2" });
    await f.call(`/api/pi/action-proposals/${proposal.id}/reject`, { method: "POST", json: { reason_code: "ignore" } });
    expect((await f.call("/api/pi/inbox/todos")).body.open).toHaveLength(0);
  });
});
