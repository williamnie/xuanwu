import { afterEach, expect, test } from "bun:test";
import { bench, type Bench } from "../exam/bench.ts";
import { buildTools } from "../tools.ts";
import { dayAt, localInstant, nextPeriod, validDay } from "./time.ts";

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

test("个人待办明天才出现，完成重复期后不会建出第二个 T", async () => {
  const b = lab = await bench({ timeZone: "Asia/Shanghai" });
  b.clock.set(Date.UTC(2027, 2, 8, 2));
  const first = b.core.todos.change("todo:new", "0", { op: "create", title: "核对发票", day: "2027-03-09", repeat: "daily" });
  expect(b.core.todos.mine("today")).toHaveLength(0);
  expect(b.core.todos.mine("upcoming")).toHaveLength(1);
  expect(b.core.store.get<{ n: number }>("select count(*) n from alarms where todo=1")?.n).toBe(0);
  b.clock.set(Date.UTC(2027, 2, 8, 18));
  const [now] = b.core.todos.mine("today");
  expect(now.subjectKey).toBe(first.subjectKey);
  b.core.todos.change(now.subjectKey, now.version, { op: "complete" });
  expect(() => b.core.todos.change(now.subjectKey, now.version, { op: "complete" })).toThrow("变了");
  expect(b.core.store.get<{ n: number }>("select count(*) n from todos")?.n).toBe(1);
  expect(b.core.todos.mine("today")).toHaveLength(0);
  expect(b.core.todos.mine("upcoming")[0].day).toBe("2027-03-10");
});
