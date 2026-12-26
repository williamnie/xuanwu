import { afterEach, expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { atHour, dayKey } from "../clock.ts";
import { closeWeb, lab, openWeb } from "../exam/web.ts";
import { Book } from "../packages/issues/book.ts";
import type { UsageReport } from "./usage.ts";

afterEach(closeWeb);
async function setup() {
  const web = await openWeb();
  const { store, clock } = lab!.core;
  const today = atHour(clock.now(), 0);
  const add = (at: number, amount: number, data: object) =>
    store.insert("journal", { kind: "usage", at, amount, text: JSON.stringify(data) });
  const read = async (days: number) => {
    const res = await web.get("/api/usage?days=" + days);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    return await res.json() as UsageReport;
  };
  return { web, today, add, read };
}
const main = { source: "main", provider: "甲", model: "模型", input: 2, cached: 6, cacheWrite: 2, output: 10, calls: 1, usd: 1 };
const code = { ...main, source: "code", input: 10, cached: 0, cacheWrite: 0, usd: 2, estimated: true };

test("按本地零点分天，补齐空日，按全部输入算缓存率，今天和七天都不多取一天", async () => {
  const { today, add, read } = await setup();
  add(atHour(today, 0, -6) - 1, 20, main);
  add(atHour(today, 0, -6), 20, main);
  add(today - 1, 20, code);
  add(today, 20, main);
  add(today, 20, { ...code, source: "helper", estimated: false });
  const week = await read(7);
  expect(week.days.map(d => d.day)).toEqual(Array.from({ length: 7 }, (_, i) => dayKey(atHour(today, 0, i - 6))));
  expect(week.days.map(d => d.tokens)).toEqual([20, 0, 0, 0, 0, 20, 40]);
  expect(week.days[5].code).toMatchObject({ usd: 2, estimated: 1 });
  expect(week.days[6].main.usd).toBe(1);
  expect(week.days[6].other.usd).toBe(2);
  expect(week.total).toMatchObject({ tokens: 80, usd: 6, cacheRate: 0.3, estimated: 1, unpriced: 0 });
  expect((await read(1)).total).toMatchObject({ tokens: 40, usd: 3, estimated: 0 });
  expect((await read(30)).total.usd).toBe(7);
});

test("没数据时没有缓存率和金额，明细按需取，快照不算用量", async () => {
  const { web, read } = await setup();
  const empty = await read(30);
  expect(empty.days).toHaveLength(30);
  expect(empty.total).toMatchObject({ tokens: 0, usd: null, cacheRate: null, unpriced: 0 });
  expect([empty.sources, empty.models, empty.projects, empty.issues]).toEqual([[], [], [], []]);
  expect((await web.get("/api/usage?days=300")).status).toBe(400);
  const state = await web.state();
  for (const key of ["usage", "tokensToday", "usdToday", "unpriced"]) expect(state).not.toHaveProperty(key);
});

test("只有老流水仍计入缓存和总数，旧输入已经含缓存写，不补价或猜模型", async () => {
  const { today, add, read } = await setup();
  add(today, 21, { input: 8, cached: 12, output: 1, calls: 1 });
  const old = await read(1);
  expect(old.total).toMatchObject({ tokens: 21, usd: null, unpriced: 1, cacheRate: 0.6 });
  expect(old.sources[0]).toMatchObject({ name: "以前没分", tokens: 21 });
  expect(old.models[0].name).toBe("模型未知");
  expect(old.issues).toEqual([]);
});

test("缺价只漏金额，零美元算有价，只报总数的 token 不进缓存率分母", async () => {
  const { today, add, read } = await setup();
  add(today, 20, { ...main, usd: 0 });
  add(today, 20, { ...code, issueId: 31, usd: null, estimated: false });
  add(today, 90, { ...code, issueId: 32, provider: "乙", input: 0, output: 0, unsplit: 90 });
  const data = await read(1);
  expect(data.total).toMatchObject({ tokens: 130, usd: 2, estimated: 1, unpriced: 1, cacheRate: 0.3, unsplit: 90 });
  expect(data.models).toHaveLength(2);
  expect(data.sources.find(s => s.name === "主脑")?.usd).toBe(0);
  expect(data.days[0].code).toMatchObject({ tokens: 110, usd: 2, unpriced: 1 });
  expect(data.issues.map(i => i.id)).toEqual([32]);
});

test("按项目和 issue 合并多次用量，归档翻页以外的也能排进前十，不返回正文", async () => {
  const { today, web, add, read } = await setup();
  const book = new Book(join(web.dir, "plugins/issues"), () => today, () => web.dir);
  const list = book.create(Array.from({ length: 22 }, (_, i) => ({
    title: "改页面" + i, project: i < 2 ? "~/甲" : "~/乙", body: "验收标准：这里是正文",
  })), { machine: "本机", by: "主人" });
  for (const [i, one] of list.entries()) {
    book.set(one.id, { status: "done" });
    add(today, 20, { ...code, issueId: one.id, usd: i + 1 });
  }
  add(today, 20, { ...main, source: "title", issueId: list[0].id, usd: 30 });
  const data = await read(7);
  expect(data.issues.map(i => i.usd)).toEqual([31, 22, 21, 20, 19, 18, 17, 16, 15, 14]);
  expect(data.issues[0]).toMatchObject({ id: list[0].id, title: "改页面0", tokens: 40, estimated: 1 });
  expect(data.projects.find(p => p.name === "~/甲")).toMatchObject({ usd: 33, tokens: 60 });
  expect(JSON.stringify(data)).not.toContain("这里是正文");
});

test("没挂 issue 的代码活，按开工时的目录归项目，即使跨天也不丢", async () => {
  const { today, web, add, read } = await setup();
  lab!.core.store.insert("journal", { kind: "file", status: "code", at: today - 1,
    text: JSON.stringify({ job: "J8", path: join(realpathSync(web.dir), "网站") }) });
  add(today, 20, { ...code, job: "J8" });
  expect((await read(1)).projects[0]).toMatchObject({ name: "~/网站", usd: 2 });
});
