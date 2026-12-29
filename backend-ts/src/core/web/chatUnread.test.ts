import { afterEach, expect, test } from "bun:test";
import { closeWeb, lab, openWeb } from "../exam/web.ts";
import { chatUnread, badgeText, atLatest } from "./chatUnread.ts";
import type { State } from "./state.ts";

afterEach(closeWeb);
function memory() {
  const saved = new Map<string, string>();
  return { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { saved.set(key, value); } };
}
const snap = (marks: Array<[number, number]>, instanceId = "a") => ({ instanceId, chatMarks: marks, talk: [] });

test("首次打开不把历史全算作未读，重连、跨天和同一毫秒多条消息按编号计一次", () => {
  const store = memory(), unread = chatUnread(store);
  expect(unread.update(snap([[10, 4]]))).toBe(0);
  const next = snap([[11, 1], [10, 6], [10, 5], [10, 4]]);
  expect(unread.update(next)).toBe(3);
  expect(unread.update(next)).toBe(3);
  expect(chatUnread(store).update(next)).toBe(3);
  expect(unread.update(snap([[12, 9]], "b"))).toBe(0);
  expect(unread.update(next)).toBe(3);
  unread.read();
  expect(chatUnread(store).update(next)).toBe(0);
  expect(unread.update(snap([[86400011, 7], ...next.chatMarks]))).toBe(1);
});

test("未读包括被收进操作卡的消息和到点放出的汇报；自己的话和操作流水不计", async () => {
  const web = await openWeb(), core = lab!.core;
  const unread = chatUnread(memory());
  expect(unread.update(await web.state())).toBe(0);
  const at = core.clock.now(), text = "需要现在核对吗？";
  const held = core.record("proactive", "等汇报", "测试", undefined, true);
  core.record("owner", "我的消息", "测试");
  core.record("system", "操作记录", "测试");
  expect(unread.update(await web.state())).toBe(0);
  core.record("proactive", text, "测试");
  core.store.insert("todos", { title: "核对", want: "核对", by_owner: 1, by_name: "主人", next_kind: "ask_owner",
    next_text: text, created_at: at, updated_at: at });
  const pending = await web.state();
  expect(pending.talk.some(line => line.text === text)).toBe(false);
  expect(unread.update(pending)).toBe(1);
  unread.read();
  core.store.run("update todos set state='done'");
  expect(unread.update(await web.state())).toBe(0);
  core.store.run("update conversation set held=0,at=? where id=?", core.clock.now() + 1, held);
  core.record("reminder", "该出发了", "测试");
  core.record("reply", "已收到", "测试");
  expect(unread.update(await web.state())).toBe(3);
});

test("超过 60 条也能计数，显示封顶；旧中枢和无法存储时仍能用", async () => {
  const web = await openWeb(), u = chatUnread(memory());
  u.update(await web.state());
  for (let i = 0; i < 78; i++) lab!.core.record("reply", "答复", "测试");
  expect(u.update(await web.state())).toBe(78);
  for (let i = 0; i < 42; i++) lab!.core.record("reply", "答复", "测试");
  expect(badgeText(u.update(await web.state()))).toBe("99+");
  expect([0, 1, 99].map(badgeText)).toEqual(["", "1", "99"]);
  const old = chatUnread({ getItem() { throw Error(); }, setItem() { throw Error(); } });
  old.update({ talk: [] });
  expect(old.update({ talk: [{ at: 1, id: 1, how: "owner" }, { at: 2, id: 2, how: "reply" }] as State["talk"] })).toBe(1);
  old.read();
  expect(old.update({ talk: [] })).toBe(0);
});

test("正在看最新对话才能清掉未读，后台、历史、遮挡和往上翻都保留", () => {
  const visible = { live: true, focused: true, visible: true, covered: false, height: 400, remaining: 0 };
  expect(atLatest(visible)).toBe(true);
  for (const diff of [{ live: false }, { focused: false }, { visible: false }, { covered: true }, { height: 0 }, { remaining: 80 }])
    expect(atLatest({ ...visible, ...diff })).toBe(false);
});
