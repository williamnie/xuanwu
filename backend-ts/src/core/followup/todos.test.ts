import { afterEach, expect, test } from "bun:test";
import { bench, type Bench } from "../exam/bench.ts";
import { buildTools } from "../tools.ts";
import { addDate, dayAt, localInstant, nextPeriod, validDay } from "./time.ts";
import { subjectsOf } from "../subjects.ts";
import { feedOf } from "../app/feed.ts";

let lab: Bench | undefined;
afterEach(() => { lab?.dispose(); lab = undefined; });
const call = async (b: Bench, args: object) => {
  const found = buildTools(b.core).find(one => one.name === "save_todo")!;
  const result = await found.execute("todo", args as never, undefined, undefined, undefined as never);
  return (result.content[0] as { text: string }).text;
};

test("只记进度不会丢检查和报告，清检查也只清那一项", async () => {
  const b = lab = await bench({ timeZone: "Asia/Shanghai" });
  b.clock.set(Date.UTC(2027, 2, 10, 2));
  await b.turn("owner", "下午看看复测，明早不管怎样都告诉我");
  expect(await call(b, {
    title: "跟复测", want: "对方试新版", next: "wait_for", next_step: "等复测",
    next_at: "2027-03-10 14:00", report_by: "2027-03-11 09:00",
  })).toContain("T1");
  const clocks = () => b.core.store.all("select id,purpose,at,state from alarms where todo=1 and state='set' order by purpose");
  const original = clocks();
  expect(original).toEqual([
    { id: expect.any(Number), purpose: "check", at: Date.UTC(2027, 2, 10, 6), state: "set" },
    { id: expect.any(Number), purpose: "report", at: Date.UTC(2027, 2, 11, 1), state: "set" },
  ]);
  await b.turn("result", "对方收到测试包", { followsUp: true });
  expect(await call(b, { id: "T1", known: "对方已收，没试完" })).toContain("T1");
  expect(clocks()).toEqual(original);
  expect(await call(b, { id: "T1", next_at: null })).toContain("T1");
  expect(clocks()).toEqual([original[1]]);
  await b.reboot();
  expect(clocks()).toEqual([original[1]]);
  b.clock.set(Date.UTC(2027, 2, 11, 1, 0, 1));
  b.core.tick();
  await b.reboot();
  const rows = b.core.store.all("select text from conversation where channel='承诺报告'");
  expect(rows).toHaveLength(1);
  expect(rows[0].text).toContain("对方已收，没试完");
});

test("日历日期按中枢时区，夏令时缺失拒绝、重叠取首次，月底回到原锚点", () => {
  expect(validDay("2028-02-29")).toBe(true);
  expect(validDay("2027-02-29")).toBe(false);
  expect(dayAt(Date.UTC(2027, 2, 8, 19), "Asia/Shanghai")).toBe("2027-03-09");
  expect(() => localInstant("2027-03-14", "02:30", "America/New_York")).toThrow("不存在");
  expect(localInstant("2027-11-07", "01:30", "America/New_York")).toBe(Date.UTC(2027, 10, 7, 5, 30));
  expect(nextPeriod("monthly", "2027-01-31", "2027-02-28", "2027-03-01")).toBe("2027-03-31");
});

test("单停复查钟后保存普通进度、重启都不重建它，原报告钟继续", async () => {
  const b = lab = await bench({ timeZone: "Asia/Shanghai" });
  b.clock.set(Date.UTC(2027, 2, 10, 2));
  await b.turn("owner", "下午看一次，明早一定告诉我结果");
  await call(b, { title: "等复测", want: "核对复测", next: "check_at", next_step: "看测试", next_at: "2027-03-10 14:00", report_by: "2027-03-11 09:00" });
  const alarm = b.core.store.get("select id from alarms where purpose='check'")!;
  const report = b.core.store.get("select id from alarms where purpose='report'")!;
  await b.core.pressStop(`R${alarm.id}`);
  await call(b, { id: "T1", known: "本人随后看了一部分" });
  await b.reboot();
  expect(b.core.store.get("select next_at,next_kind from todos where id=1")).toMatchObject({ next_at: null, next_kind: "wait_for" });
  expect(b.core.store.all("select id,purpose from alarms where state='set'")).toEqual([{ id: report.id, purpose: "report" }]);
});

test("个人待办明天才出现，完成重复期后不会建出第二个 T", async () => {
  const zone = "Asia/Shanghai", b = lab = await bench({ timeZone: zone });
  const tomorrow = addDate(dayAt(b.clock.now(), zone), 1);
  const first = b.core.todos.change("todo:new", "0", { op: "create", title: "核对发票", day: tomorrow, repeat: "daily" });
  expect(b.core.todos.mine("today")).toHaveLength(0);
  expect(b.core.todos.mine("upcoming")).toHaveLength(1);
  expect(b.core.store.get<{ n: number }>("select count(*) n from alarms where todo=1")?.n).toBe(0);
  b.clock.set(localInstant(tomorrow, "02:00", zone));
  const [now] = b.core.todos.mine("today");
  expect(now.subjectKey).toBe(first.subjectKey);
  b.core.todos.change(now.subjectKey, now.version, { op: "complete" });
  expect(() => b.core.todos.change(now.subjectKey, now.version, { op: "complete" })).toThrow("变了");
  expect(b.core.store.get<{ n: number }>("select count(*) n from todos")?.n).toBe(1);
  expect(b.core.todos.mine("today")).toHaveLength(0);
  expect(b.core.todos.mine("upcoming")[0].day).toBe(addDate(tomorrow, 1));
});

test("本人待办从可见日期算三天，提示一天，改期后可以再次提示", async () => {
  const b = lab = await bench({ timeZone: "Asia/Shanghai" });
  b.clock.set(Date.UTC(2027, 2, 10, 2));
  const one = b.core.todos.change("todo:new", "0", { op: "create", title: "和小陈确认", day: "2027-03-13" });
  b.clock.set(Date.UTC(2027, 2, 15, 2));
  expect(b.core.todos.mine("today")[0].nudge).toBe(false);
  b.clock.set(Date.UTC(2027, 2, 16, 2));
  expect(b.core.todos.mine("today")[0].nudge).toBe(true);
  await b.reboot();
  expect(b.core.todos.mine("today")[0].nudge).toBe(true);
  b.clock.set(Date.UTC(2027, 2, 17, 2));
  expect(b.core.todos.mine("today")[0].nudge).toBe(false);
  b.core.todos.change(one.subjectKey, one.version, { op: "edit", day: "2027-03-20" });
  b.clock.set(Date.UTC(2027, 2, 23, 2));
  expect(b.core.todos.mine("today")[0].nudge).toBe(true);
  expect(b.core.store.all("select * from conversation")).toHaveLength(0);
});

test("模型重放同一封交代时认回原待办，另一次新的交代仍可新建", async () => {
  const b = lab = await bench();
  const turn = await b.turn("owner", "记成个人待办，核对登记单");
  const patch = { title: "核对登记单", want: "核对登记单", who: "owner" as const };
  const first = b.core.todos.save(undefined, patch, turn);
  await b.reboot();
  const replay = await b.turn("owner", "模型恢复上一轮");
  replay.mails = turn.mails;
  expect(b.core.todos.save(undefined, patch, replay).id).toBe(first.id);
  expect(b.core.store.all("select id from todos")).toHaveLength(1);
  expect(b.core.todos.save(undefined, patch, await b.turn("owner", "再记一件核对登记单")).id).not.toBe(first.id);
});

test("稍后只藏这一张批准，另一张照常显示，重启后按原时刻取回", async () => {
  const b = lab = await bench();
  const id = b.todo(true), turn = await b.turn("other", "两个环境的批准", { todo: id });
  for (const project of ["preview", "production"]) b.core.gate.request("deploy_production", { project, version: "1.0.0" }, turn);
  b.core.record("proactive", "两个环境都等你点头", "主动", turn);
  const initial = subjectsOf(b.core).rows.find(row => row.subjectKey === `todo:${id}`)!;
  const [first, second] = initial.pending;
  const until = b.clock.now() + 60_000;
  expect(() => b.core.snoozes.change(first.subjectKey, first.version, first.expiresAt!)).toThrow("期限");
  b.core.snoozes.change(first.subjectKey, first.version, until);
  await b.reboot();
  expect(subjectsOf(b.core).rows.find(row => row.subjectKey === initial.subjectKey)?.pending.map(one => one.subjectKey)).toEqual([second.subjectKey]);
  expect(feedOf(b.core, 0).items.some(one => one.type === "card" && one.id === first.cardId)).toBe(false);
  expect(feedOf(b.core, 0).status.waiting).toBe(1);
  await b.pass(61);
  expect(subjectsOf(b.core).rows.find(row => row.subjectKey === initial.subjectKey)?.pending).toHaveLength(2);
  expect(() => b.core.snoozes.change(first.subjectKey, first.version, b.clock.now() + 30_000)).toThrow("变了");
});

test("重启后同一封信被拆开或和新信合批，不重复建待办，也不吞下一封独立交代", async () => {
  const b = lab = await bench();
  const patch = { title: "核对登记单", want: "核对登记单", who: "owner" as const };
  const a = await b.turn("owner", "记一下核对登记单");
  const unrelated = await b.turn("owner", "顺便看一下明天的天气");
  const first = b.core.todos.save(undefined, patch, { ...a, mails: [...a.mails, ...unrelated.mails] });
  await b.reboot();
  expect(b.core.todos.save(undefined, patch, a).id).toBe(first.id);
  const next = await b.turn("owner", "再记一次核对登记单");
  expect(b.core.todos.save(undefined, patch, { ...next, mails: [...a.mails, ...next.mails] }).id).toBe(first.id);
  expect(b.core.todos.save(undefined, patch, next).id).not.toBe(first.id);
  expect(b.core.store.all("select id from todos")).toHaveLength(2);
});
