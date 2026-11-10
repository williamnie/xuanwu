import { describe, expect, test } from "bun:test";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { useProcessTimeZone } from "../../testing/timeZone.ts";
import { INBOX_PROJECT_BINDING_SUGGESTION_RESPONSE_EVENT } from "../../pi/inbox/projectBindingSuggestion.ts";
import { approveAsUser, bindingFixture, bindingSuggestions, issueProposal } from "../../pi/inbox/projectBindingSuggestion.testFixture.ts";
import { audits, MANAGED } from "./piInboxAutonomy.testFixture.ts";

useProcessTimeZone("Asia/Shanghai");

// 会话绑定项目提示的接口。全部为构造数据。
const setup = bindingFixture("xuanwu-binding-suggestion-api-");

async function suggested(f: Awaited<ReturnType<typeof setup>>) {
  for (let i = 0; i < 2; i++) await approveAsUser(f, issueProposal(f).id);
  return bindingSuggestions(f)[0]!;
}

describe("/api/pi/inbox/project-binding-suggestions", () => {
  test("lists open suggestions and accepts one", async () => {
    const f = await setup();
    const item = await suggested(f);
    const list = await f.call("/api/pi/inbox/project-binding-suggestions");
    expect(list.status).toBe(200);
    expect(list.body).toEqual([expect.objectContaining({
      id: item.id, chat: expect.objectContaining({ id: f.chats["chat-a"], label: "chat-a-label" }),
      project: { id: "demo-project", name: "Demo" }, confirmations: 2
    })]);
    const accepted = await f.call(`/api/pi/inbox/project-binding-suggestions/${item.id}`, { method: "POST", json: { accept: true } });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({ applied: true, status: "actioned", project_id: "demo-project" });
    expect(getInboxChat(f.db, f.chats["chat-a"]!)).toMatchObject({ project_binding: "user_bound", project_id: "demo-project" });
    expect((await f.call("/api/pi/inbox/project-binding-suggestions")).body).toEqual([]);
    expect(audits(f.db, INBOX_PROJECT_BINDING_SUGGESTION_RESPONSE_EVENT).map((event) => event.decision)).toEqual(["accept"]);
  });

  test("dismiss leaves the chat unbound; bad input and managed executors are refused", async () => {
    const f = await setup();
    const item = await suggested(f);
    expect((await f.call(`/api/pi/inbox/project-binding-suggestions/${item.id}`, { method: "POST", json: {} })).status).toBe(400);
    expect((await f.call(`/api/pi/inbox/project-binding-suggestions/${item.id}`, {
      method: "POST", json: { accept: true }, headers: MANAGED
    })).status).toBe(403);
    expect((await f.call("/api/pi/inbox/project-binding-suggestions/999999", { method: "POST", json: { accept: true } })).status).toBe(404);
    const dismissed = await f.call(`/api/pi/inbox/project-binding-suggestions/${item.id}`, { method: "POST", json: { accept: false } });
    expect(dismissed.body).toMatchObject({ applied: false, status: "ignored" });
    expect(getInboxChat(f.db, f.chats["chat-a"]!)!.project_binding).toBe("none");
    expect((await f.call(`/api/pi/inbox/project-binding-suggestions/${item.id}`, { method: "POST", json: { accept: true } })).status).toBe(409);
  });
});
