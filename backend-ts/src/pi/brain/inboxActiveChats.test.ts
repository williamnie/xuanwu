import { expect, test } from "bun:test";
import { autonomyFixture } from "../../http/pi/piInboxAutonomy.testFixture.ts";
import { setInboxChatTier } from "../../db/repositories/inbox/inboxChats.ts";
import { ingestInboxEvent } from "../inbox/inboxIngest.ts";
import { activeInboxChats } from "./inboxActiveChats.ts";
import { BRAIN_TOOL_OUTPUT_MAX, createPiBrainReadTools } from "./brainReadTools.ts";

const setup = autonomyFixture("xuanwu-active-chats-");
const WINDOW = { from: "2026-10-31T00:00:00.000Z", to: "2026-11-01T00:00:00.000Z" };

test("lists active chats with their latest lines, newest first, and skips excluded chats", async () => {
  const f = await setup();
  const items = activeInboxChats(f.db, WINDOW);
  expect(items.map((item) => item.label).sort()).toEqual(["chat-a-label", "chat-b-label", "group-x-label"]);
  const chatA = items.find((item) => item.label === "chat-a-label")!;
  expect(chatA).toMatchObject({ messages_in_window: 2, chat_id: f.chats["chat-a"] });
  expect(chatA.recent.map((line) => line.text)).toEqual(["明早九点提醒我交周报", "顺便记个 bug：导出按钮没反应"]);
  setInboxChatTier(f.db, f.chats["chat-a"]!, "excluded");
  expect(activeInboxChats(f.db, WINDOW).map((item) => item.label)).not.toContain("chat-a-label");
  expect(activeInboxChats(f.db, { from: "2026-11-02T00:00:00.000Z", to: "2026-11-03T00:00:00.000Z" })).toEqual([]);
});

test("a busy day still fits inside the tool output cap", async () => {
  const f = await setup();
  for (let chat = 0; chat < 15; chat += 1) {
    for (let message = 0; message < 6; message += 1) {
      ingestInboxEvent(f.db, {
        type: "event", id: `busy-${chat}-${message}`, occurred_at: `2026-10-31T10:${String(chat).padStart(2, "0")}:${String(message).padStart(2, "0")}.000Z`,
        chat: { key: `busy-${chat}`, type: "group", label: `一个名字很长的工作群 ${chat}` }, thread_key: "",
        sender: { key: `u-${chat}`, name: `同事${chat}` }, is_self: false, text: "这是一条很长的消息，".repeat(30),
        truncated: false, reply_target: { chat: `busy-${chat}` }, hints: {}, url: null
      }, { source: "demo-im", selfIds: ["u-self"], now: new Date("2026-10-31T11:00:00.000Z") });
    }
  }
  const items = activeInboxChats(f.db, WINDOW);
  expect(items).toHaveLength(6);
  // 再放 20 条等用户决定的事项，整个概览仍不被截断。
  for (let index = 0; index < 20; index += 1) f.inboxProposal({ summary: `待确认事项 ${index}：${"内容".repeat(20)}` });
  const overview = createPiBrainReadTools(f.db, { source: "runner_chat" }).find((tool) => tool.name === "inbox_overview")!;
  const result = await overview.execute("t", {} as never, undefined, undefined, {} as never);
  const text = (result.content[0] as { text: string }).text;
  expect(text).toContain("active_chats");
  expect(text).not.toContain("已截断");
  expect(text.length).toBeLessThanOrEqual(BRAIN_TOOL_OUTPUT_MAX);
});
