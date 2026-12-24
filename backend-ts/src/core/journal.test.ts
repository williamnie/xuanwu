import { afterEach, expect, test } from "bun:test";
import { bench, type Bench } from "./exam/bench.ts";
import { Store } from "./db.ts";

let b: Bench;
afterEach(() => b?.dispose());

test("流水只增不改；做成了的不会被迟到的失败盖掉", async () => {
  b = await bench();
  const { journal, store } = b.core;
  journal.add("start", { action: 7 });
  expect(journal.outcome(7)).toBe("running");
  journal.add("unclear", { action: 7 });
  expect(journal.outcome(7)).toBe("unclear");
  journal.receipt(7, undefined, { ok: true, text: "" });
  journal.receipt(7, undefined, { ok: false, text: "超时" });
  expect(journal.outcome(7)).toBe("done");
  expect(() => store.run("update journal set text='x'")).toThrow("只增不改");
  expect(() => store.run("delete from journal")).toThrow("只增不改");
});

test("同一时刻只有一个玄武", async () => {
  b = await bench();
  expect(() => new Store(`${b.dir}/xuanwu.db`)).toThrow("已经有一个玄武");
});

test("信箱：同一封平台消息不收两遍；主人的先办；同一个对话连着来的合成一批", async () => {
  b = await bench();
  const { inbox } = b.core;
  expect(inbox.put({ who: "other", name: "小王", channel: "工作单聊", body: "在吗", key: "m1" })).toBeTruthy();
  expect(inbox.put({ who: "other", name: "小王", channel: "工作单聊", body: "在吗", key: "m1" })).toBeUndefined();
  inbox.put({ who: "other", name: "张三", channel: "工作单聊", body: "看下日志" });
  inbox.put({ who: "other", name: "小王", channel: "工作单聊", body: "报表排序不对" });
  inbox.put({ who: "owner", name: "主人", channel: "手机", body: "几点了" });
  expect(inbox.next().map(m => m.body)).toEqual(["几点了"]);
  inbox.done([4]);
  expect(inbox.next().map(m => m.body)).toEqual(["在吗", "报表排序不对"]);
});

test("每天花的 token 超过主人定的数，提醒一次", async () => {
  b = await bench({ dailyTokenAlert: 1000 });
  for (let i = 0; i < 3; i++) b.core.options.brain.onUsage?.({ input: 600, cached: 0, output: 10, calls: 1 });
  expect(b.core.store.all("select text from conversation where how='system'").length).toBe(1);
});
