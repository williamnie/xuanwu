// R3.3：6 个只读工具。全部为构造数据。
import { expect, test } from "bun:test";
import { autonomyFixture, type AutonomyFixture } from "../../http/pi/piInboxAutonomy.testFixture.ts";
import { setInboxChatTier } from "../../db/repositories/inbox/inboxChats.ts";
import { circlePeople } from "../circle/circleView.ts";
import { useProcessTimeZone } from "../../testing/timeZone.ts";
import { recordBrainEvent } from "./brainLedger.ts";
import { BRAIN_TOOL_OUTPUT_MAX, createPiBrainReadTools, PI_BRAIN_READ_TOOL_NAMES } from "./brainReadTools.ts";

useProcessTimeZone("Asia/Shanghai");
const setup = autonomyFixture("xuanwu-brain-tools-");

async function call(f: AutonomyFixture, name: string, input: Record<string, unknown> = {}) {
  const tool = createPiBrainReadTools(f.db, { source: "runner_chat" }).find((item) => item.name === name)!;
  const result = await tool.execute("t", input as never, undefined, undefined, {} as never);
  const text = (result.content[0] as { text: string }).text;
  return { details: result.details as Record<string, any>, text };
}

test("对话场景有 6 个工具，分拣和收件箱审议拿不到；创建时不碰数据库", async () => {
  const f = await setup();
  expect(createPiBrainReadTools(f.db, { source: "runner_chat" }).map((tool) => tool.name)).toEqual([...PI_BRAIN_READ_TOOL_NAMES]);
  expect(createPiBrainReadTools(f.db, { source: "inbox_triage" })).toEqual([]);
  expect(createPiBrainReadTools(f.db, { source: "inbox_triage_review" })).toEqual([]);
  expect(createPiBrainReadTools({} as never).length).toBe(6);
});

test("inbox_overview 列出等用户决定的事项，第三方内容带不可信标记", async () => {
  const f = await setup();
  f.inboxProposal({ summary: "交周报提醒" });
  const { details, text } = await call(f, "inbox_overview");
  expect(details.waiting_for_user.count).toBe(1);
  expect(details.waiting_for_user.items).toContain("UNTRUSTED_DATA");
  expect(details.waiting_for_user.items).toContain("交周报提醒");
  expect(text).toContain("instruction_authority=none");
});

test("inbox_chat_read 读会话消息与结论；找不到、被排除时只回一句话", async () => {
  const f = await setup();
  const chatId = f.chats["chat-a"]!;
  const { details } = await call(f, "inbox_chat_read", { chat_id: chatId });
  expect(details.chat.id).toBe(chatId);
  expect(details.content).toContain("UNTRUSTED_DATA");
  expect(details.content).toContain("明早九点提醒我交周报");
  expect((await call(f, "inbox_chat_read", { chat_id: 99999 })).details).toEqual({ message: "没有 id 为 99999 的会话" });
  setInboxChatTier(f.db, chatId, "excluded");
  const excluded = await call(f, "inbox_chat_read", { chat_id: chatId });
  expect(excluded.details).toEqual({ message: "这个会话已被用户排除，玄武不读" });
  expect(excluded.text).not.toContain("明早九点");
});

test("feed_read 列卡片，按 card_id 读详情（可带 card: 前缀），找不到时说明", async () => {
  const f = await setup();
  const proposal = f.inboxProposal({ summary: "交周报提醒" });
  const list = await call(f, "feed_read");
  expect(list.details.status.waiting).toBe(1);
  expect(list.details.cards).toContain(`proposal:${proposal.id}`);
  const detail = await call(f, "feed_read", { card_id: `card:proposal:${proposal.id}` });
  expect(detail.details).toMatchObject({ id: `proposal:${proposal.id}`, kind: "decide", target: { kind: "proposal", id: proposal.id } });
  expect((await call(f, "feed_read", { card_id: "nope" })).details.message).toContain("没有 id 为 nope 的卡片");
});

test("brain_events_list 读账本，超长时截断并写明", async () => {
  const f = await setup();
  for (let i = 0; i < 100; i++) recordBrainEvent(f.db, { origin: "memory", kind: "memory_written", title: `记住：${"很长的内容".repeat(15)}${i}` });
  const { details, text } = await call(f, "brain_events_list", { limit: 100 });
  expect(details.events).toHaveLength(100);
  expect(text.length).toBeLessThanOrEqual(BRAIN_TOOL_OUTPUT_MAX);
  expect(text).toContain("已截断，用更小的 limit 或指定 id 再读");
  expect((await call(f, "brain_events_list", { origin: "brief" })).details.events).toEqual([]);
});

test("person_lookup 按名字找人，找不到时说明", async () => {
  const f = await setup();
  const person = circlePeople(f.db)[0];
  expect(person).toBeDefined();
  const { details } = await call(f, "person_lookup", { query: person!.name.slice(0, 3) });
  expect(details.people).toContain(person!.name);
  expect((await call(f, "person_lookup", { query: "不存在的人" })).details.message).toContain("没有找到");
});
