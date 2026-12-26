import { afterEach, expect, test } from "bun:test";
import { fauxAssistantMessage as say } from "@earendil-works/pi-ai";
import { bench, type Bench } from "./exam/bench.ts";
import { fauxBrain } from "./exam/faux.ts";
import { brainOf, type Brain } from "./model.ts";
import { modelSorter } from "./packages/sorter.ts";
import { researchPackage } from "./packages/research.ts";

let b: Bench;
afterEach(() => b?.dispose());
const rows = () => b.core.store.all("select amount, text from journal where kind='usage' order by id").map(row => ({ amount: row.amount, ...JSON.parse(row.text) }));
const notices = () => b.core.store.all("select text from conversation where how='system'").map(row => row.text);
const tokens = { input: 7, cached: 11, cacheWrite: 3, output: 2, calls: 1 };
const code = { ...tokens, source: "code" as const, provider: "codex", model: "gpt-6.2-sol", job: "J2", issueId: 7, machine: "linux" };

test("五种来源各记一笔，缓存写入不重复算，Pi 用原价，代码活按基础价估", async () => {
  b = await bench();
  const brain = b.core.options.brain, used = brain.onUsage!;
  const model = brain.runtime.getModel("openai-codex", code.model)!;
  const answer = say("好");
  Object.assign(answer.usage, { input: 7, cacheRead: 11, cacheWrite: 3, output: 2, totalTokens: 23 });
  answer.usage.cost.total = 0.123;
  const fake = brainOf({ streamSimple: () => ({ result: async () => answer }) } as unknown as Brain["runtime"], model);
  fake.onUsage = used;
  await fake.runtime.streamSimple(model, { messages: [] }).result();
  for (const source of ["helper", "sort", "title"] as const) used({ ...tokens, source, model: model.id, provider: model.provider, usd: 1 });
  used(code);
  const entries = rows();
  expect(entries.map(one => one.source)).toEqual(["main", "helper", "sort", "title", "code"]);
  for (const one of entries) expect(one).toMatchObject({ ...tokens, amount: 23, model: code.model });
  expect(entries[0]).toMatchObject({ provider: model.provider, usd: 0.123, machine: "本机", estimated: false });
  const price = model.cost;
  const estimate = (7 * price.input + 11 * price.cacheRead + 3 * price.cacheWrite + 2 * price.output) / 1e6;
  expect(entries[4]).toMatchObject({ ...code, estimated: true, usd: estimate });
  expect(b.core.journal.usage(0).tokens).toBe(115);
  expect(b.core.journal.usage(0).usd).toBeCloseTo(3.123 + estimate, 9);
});

test("共用一个模型时，帮手、分拣和主脑仍按调用分开记，没价的只算 token", async () => {
  const { brain } = await fauxBrain([say("晴"), say("[]"), say("好")]);
  b = await bench({ brain });
  const worker = researchPackage({ brain, source: () => ({ id: "假的", search: async () => [] }) }).workers![0];
  await new Promise<void>(resolve => worker.start({ id: "J8", task: "查天气", progress() {}, finish: () => resolve() }));
  await modelSorter(brain)([], { now: b.clock.now(), care: "", doing: [], cards: [] }, new AbortController().signal);
  await brain.runtime.completeSimple(brain.model, { messages: [] });
  const entries = rows();
  expect(entries.map(one => one.source)).toEqual(["helper", "sort", "main"]);
  expect(entries[0]).toMatchObject({ job: "J8", usd: null });
  expect(entries[2].job).toBeNull();
  expect(b.core.journal.usage(0).usd).toBeNull();
});

test("旧流水只读，查不到价不按免费算，缓存再多也不会触发美元提醒", async () => {
  b = await bench();
  const before = JSON.stringify({ input: 8, cached: 9, output: 3, calls: 1 });
  const id = b.core.journal.add("usage", { amount: 20, text: before });
  const used = b.core.options.brain.onUsage!;
  used({ ...code, model: "没收录", cached: 2_000_000 });
  expect(rows()[1].usd).toBeNull();
  expect(b.core.journal.usage(0)).toMatchObject({ tokens: 2_000_032, usd: null, unpriced: 2 });
  used({ ...tokens, usd: 19 });
  expect(notices()).toEqual([]);
  used({ ...code, input: 1_000_000, cached: 0, cacheWrite: 0, output: 0 });
  used({ ...tokens, usd: 1 });
  expect(notices()).toHaveLength(1);
  expect(notices()[0]).toMatch(/主脑.*19\.00.*代码活.*估.*2\.00/);
  expect(b.core.store.get("select text from journal where id=?", id)!.text).toBe(before);
});

test("每天按主人定的美元数提醒一次，重启不重报，隔天重算", async () => {
  b = await bench({ dailyUsdAlert: 0.5 });
  const spend = () => b.core.options.brain.onUsage!({ ...tokens, usd: 0.5 });
  spend();
  await b.reboot();
  spend();
  expect(notices()).toHaveLength(1);
  b.clock.set(b.clock.now() + 86400000);
  spend();
  expect(notices()).toHaveLength(2);
});

test("只有总数的代码活按输入基础价估，叫停时最后报的用量也入账", async () => {
  const { codePackage } = await import("./packages/code.ts");
  b = await bench();
  const pack = codePackage({ dir: b.dir + "/code", home: b.dir, rules: () => ({}), onUsage: b.core.options.brain.onUsage,
    coders: () => [{ id: "codex", name: "Codex", run: ({ step }) => ({
      done: new Promise<void>(() => {}),
      async stop() { step({ used: { input: 0, cached: 0, output: 0, unsplit: 100, calls: 1 } }); return true; },
    }) }] });
  const run = pack.workers!.find(w => w.name === "code")!.start({ id: "J1", task: "改", log: b.core.journal.log({}), args: { project: "~", model: code.model, issueId: 3, issueTitle: () => null }, progress() {}, finish() {} });
  await run.stop();
  expect(rows()).toHaveLength(1);
  expect(rows()[0]).toMatchObject({ source: "code", job: "J1", machine: "本机", provider: "codex", issueId: 3, model: code.model, estimated: true, amount: 100, usd: 0.0002 });
});
