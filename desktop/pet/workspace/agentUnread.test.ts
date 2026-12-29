import { expect, test } from "bun:test";
import { agentUnread } from "./agentUnread.ts";

function memory() {
  const saved = new Map<string, string>();
  return { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) };
}
const iso = (at: number) => new Date(at).toISOString();
const detail = (id: string, at: number) => ({
  id: "codex:same", subject_key: id, last_active_at: iso(at), turns: [{ seq: 1, assistant: "改好了", at: iso(at) }],
});

test("初次连接不补历史，空快照后补回旧会话也不亮；同名跨电脑分开算，每个会话只数一次", () => {
  const storage = memory(), cursor = agentUnread(storage);
  expect(cursor.update("a", [], 10).size).toBe(0);
  expect(cursor.update("a", [["one", 5]], 20).size).toBe(0);
  const marks: [string, number][] = [["one", 12], ["two", 13]];
  expect(cursor.update("a", marks, 20).size).toBe(2);
  expect(cursor.update("a", [["one", 14], ["two", 13]], 25).size).toBe(2);
  expect(cursor.read(detail("one", 12))).toBe(false);
  expect(cursor.read(detail("one", 14))).toBe(true);
  expect([...agentUnread(storage).update("a", marks, 30).keys()]).toEqual(["two"]);
  expect(agentUnread(storage).update("b", marks, 30).size).toBe(0);
  expect(agentUnread(storage).update("a", [["one", 31]], 40).size).toBe(1);
});

test("空正文、过期详情不清未读，转发回执按收到的状态和时间识别", () => {
  const cursor = agentUnread(memory());
  cursor.update("hub", [], 10);
  const marks = cursor.update("hub", [["one", 20]], 21);
  expect(cursor.read({ ...detail("one", 20), turns: [] })).toBe(false);
  expect(cursor.read(detail("two", 20))).toBe(false);
  const receipt = { message_id: "1", client_message_id: "x", created_at: iso(15), updated_at: iso(20) };
  const session = detail("one", 12);
  expect(cursor.read({ ...session, messages: [{ ...receipt, status: "running" }] })).toBe(false);
  expect(marks.size).toBe(1);
  expect(cursor.read({ ...session, messages: [{ ...receipt, status: "waiting_approval" }] })).toBe(true);
  expect(marks.size).toBe(0);
  cursor.update("hub", [["one", 26]], 27);
  expect(cursor.read({ ...session, messages: [{ ...receipt, status: "failed", updated_at: iso(26) }] })).toBe(true);
});

test("存储被禁用时也能记住已读，旧中枢没提供标记时不报错", () => {
  const cursor = agentUnread({ getItem() { throw Error(); }, setItem() { throw Error(); } });
  expect(cursor.update("hub", undefined, 10).size).toBe(0);
  cursor.update("hub", [], 10);
  expect(cursor.update("hub", [["one", 20]], 21).size).toBe(1);
  expect(cursor.read(detail("one", 20))).toBe(true);
  expect(cursor.update("hub", [["one", 20]], 22).size).toBe(0);
});

test("续聊结果等正文抵达才算已读，未匹配到原话时也能通过新答复确认", () => {
  const cursor = agentUnread(memory());
  cursor.update("hub", [], 10);
  cursor.update("hub", [["one", 20]], 21);
  const message = { message_id: "1", client_message_id: "x", created_at: iso(15), updated_at: iso(20), status: "completed" as const };
  const session = { ...detail("one", 12), messages: [message] };
  expect(cursor.read(session)).toBe(false);
  expect(cursor.read({ ...detail("one", 19), messages: [message] })).toBe(true);
  cursor.update("hub", [["one", 30]], 31);
  const next = { ...message, turn_seq: 2, updated_at: iso(30) };
  expect(cursor.read({ ...session, messages: [next] })).toBe(false);
  expect(cursor.read({ ...session, messages: [next], turns: [{ seq: 3, assistant: "改完了", at: iso(28) }] })).toBe(true);
});
