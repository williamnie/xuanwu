import { expect, test } from "bun:test";
import { join } from "node:path";
import { createAssistantMessageEventStream, fauxAssistantMessage as say } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { bench } from "./bench.ts";
import { fauxBrain } from "./faux.ts";
import { feedOf } from "../app/feed.ts";
import { usageFrom } from "../usage.ts";
import { CAP, limitsOf, RECENT_MAX, sizeOf, SUMMARY_MAX } from "../context/budget.ts";
import { Generations } from "../context/generations.ts";
import { apply, itemsOf, mailsOf, sizeOfSaid } from "../context/projection.ts";
import { wrongWith } from "../context/compaction.ts";
import { countText } from "../context/tokens.ts";
import type { Worker } from "../package.ts";
import type { Issue } from "../packages/issues/book.ts";

const now = () => performance.now();
const log = "核对发布结果".repeat(1_300);
const query = "49 咋样了，我看在等待验收？";
const text = "帮我记一下这次复查的进展";
const stats = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return { n: sorted.length, p95: sorted[Math.ceil(0.95 * sorted.length) - 1], max: sorted.at(-1)! };
};
const report = (label: string, data: object) => console.info(label, JSON.stringify(data,
  (_, value) => typeof value === "number" ? Number(value.toFixed(3)) : value));

/** 只替换模型服务、看板读取及三个并发的只读评审者。信箱、工具目录、压缩和回话落库都走 Core。 */
async function setup(mode: "off" | "hang" | "complete") {
  const main = await fauxBrain(), { runtime } = main.brain, send = runtime.streamSimple.bind(runtime);
  const reviews: Parameters<Worker["start"]>[0][] = [];
  const worker: Worker = {
    name: "fixture_review", level: "look", description: "只读复查",
    start(job) { reviews.push(job); return { stop: async () => 0 }; },
  };
  const lab = await bench({ brain: main.brain, packages: [{
    id: "issues", actions: [], workers: [worker],
    peekIssue: id => id === 49 ? { id, title: "复查导出", rev: 1, status: "doing", job: "J1", note: "", updated: 1 } as Issue : undefined,
  }] });
  const { core, clock } = lab;
  const limits = limitsOf(main.brain.model)!;
  const sent: number[] = [], summaries: number[] = [], held: ReturnType<typeof createAssistantMessageEventStream>[] = [];
  let first = 0, began = 0, finished = 0;
  // 整理开关只影响回合结束时的 prepare。主脑始终在线，假服务对每次普通输入都立即响应。
  main.brain.quotaPaused = () => mode === "off";
  runtime.streamSimple = (model, context, options) => {
    if (usageFrom.getStore()?.source === "context") {
      const stream = createAssistantMessageEventStream();
      summaries.push(sizeOf(context.messages).total);
      if (mode === "complete") {
        const message = say("本轮摘要 " + summaries.length + "，只剩导出复查。");
        stream.push({ type: "done", reason: "stop", message });
      } else held.push(stream); // 故意无视取消，直到收尾才让它返回。
      return stream;
    }
    began = now();
    sent.push(sizeOf(context.messages).total);
    const stream = send(model, context, options), push = stream.push.bind(stream);
    stream.push = event => {
      if (event.type === "text_delta" && !first) first = now();
      if (event.type === "done") finished = now();
      push(event);
    };
    return stream;
  };
  const talk = async (body: string) => {
    main.add(say(body === text ? "已记下" : "收到"));
    first = began = finished = 0;
    core.ownerSays(body, "手机");
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([core.idle(), new Promise<never>((_, reject) => {
        deadline = setTimeout(() => reject(new Error("前台消息处理超时")), 5_000);
      })]);
    } finally { clearTimeout(deadline); }
    expect(core.loop.contextStatus().predicted).toBeLessThan(limits.H);
  };
  const fill = async () => {
    for (let i = 0; i < 12 && (core.loop.contextStatus().predicted ?? 0) < limits.S; i++) {
      await talk(`第 ${sent.length + 1} 条进展，同一份日志：${log}`);
    }
    expect(core.loop.contextStatus().predicted).toBeGreaterThanOrEqual(limits.S);
  };
  const dispose = () => {
    lab.dispose();
    for (const stream of held) stream.push({ type: "done", reason: "stop", message: say("迟到的整理") });
  };
  return { core, clock, main, summaries, sent, fill, talk, reviews, dispose, timing: () => ({ first, began, finished }) };
}

test("R36 按事故十次摘要输出量重放，增长的旧稿不能绕过校验", () => {
  // 来自 context-compaction.md 的脱敏统计。用等计量的合成内容，不读取真实会话。
  const outputs = [1960, 3216, 6525, 8402, 12763, 16609, 19184, 22113, 24814, 27905];
  const inputs = [36443, 47859, 52957, 50840, 53827, 57526, 61714, 66901, 67799, 72299];
  let rejected = 0;
  for (const n of outputs) {
    const body = "。".repeat(n);
    expect(countText(body)).toBe(n);
    if (wrongWith(body, "", []) === "too-long") rejected++;
  }
  expect(rejected).toBe(9);
  report("R36 历史统计回放", { rounds: outputs.length, rejected, previousInput: stats(inputs) });
});

test("R36 连续采纳二十份新摘要，读取实际代次和原文边界，已办事项不从主库消失", async () => {
  const x = await setup("complete"), { core, sent, summaries } = x;
  const dir = join(core.options.dir, "sessions"), generations = new Generations(dir);
  const memo: number[] = [], recent: number[] = [], input: number[] = [], cuts = new Set<string>();
  try {
    for (let n = 1; n <= 20; n++) {
      const at = core.clock.now();
      core.store.insert("todos", { title: "已核对的旧事项" + n, want: "检查", state: "done", by_owner: 1, by_name: "主人", created_at: at, updated_at: at });
      await x.fill();
      for (let k = 0; k < 100 && core.loop.contextStatus().state === "preparing"; k++) await Bun.sleep(1);
      expect(summaries).toHaveLength(n);
      await x.talk(text);
      const { trim, file } = generations.read()!;
      expect(trim.memo).toContain("本轮摘要 " + n + "，");
      expect(trim.memo).not.toContain("已核对的旧事项");
      expect(core.loop.contextStatus().predicted).toBeLessThanOrEqual(CAP / 2);
      expect(trim.memo!.match(/本轮摘要/g)).toHaveLength(1);
      expect(trim.cut).toBeDefined();
      cuts.add(trim.cut!);
      const manager = SessionManager.open(join(dir, file), dir, core.options.dir);
      const shown = apply(itemsOf(manager.buildSessionProjection()), trim);
      const end = shown.findLastIndex(item => mailsOf(item).length > 0);
      expect(end).toBeGreaterThan(0);
      recent.push(shown.slice(1, end).reduce((sum, row) => sum + sizeOfSaid(row.message), 0));
      memo.push(countText(trim.memo!));
      input.push(sent.at(-1)!);
      expect(cuts.size).toBe(n);
      expect(memo.at(-1)).toBeLessThanOrEqual(SUMMARY_MAX);
      expect(recent.at(-1)).toBeLessThanOrEqual(RECENT_MAX);
    }
    expect(core.store.all("select id from journal where kind='context' and status='adopt'")).toHaveLength(20);
    expect(core.store.all("select id from todos where state='done'")).toHaveLength(20);
    expect(core.store.all("select id from conversation where how='reply'")).toHaveLength(sent.length);
    expect(core.inbox.unfinished()).toBe(0);
    expect(Math.max(...sent)).toBeLessThan(CAP);
    report("R36 本地估算 token", { boundaries: cuts.size, calls: sent.length, memo: stats(memo), recent: stats(recent),
      firstInput: stats(input), allInput: stats(sent), summaryRequest: stats(summaries) });
  } finally { x.dispose(); }
}, 60_000);

async function measure(mode: "off" | "hang") {
  const x = await setup(mode), { core, main, reviews } = x, { store } = core;
  try {
    for (let i = 0; i < 3; i++) core.jobs.start("fixture_review", "核对变更 " + i, { byOwner: true });
    await x.fill();
    const count = x.sent.length, hang = mode === "hang";
    expect(reviews).toHaveLength(3);
    expect(x.summaries).toHaveLength(Number(hang));
    // 模拟九分钟没有首段；真实延迟只读 performance.now，不用业务时钟。
    x.clock.set(x.clock.now() + 9 * 60_000);
    const last = () => store.get("select text from conversation where how='reply' order by id desc limit 1")!.text as string;
    const visible = (reply: string) => feedOf(core, 0).items.some(row => row.type === "message" && row.role === "xuanwu" && row.text === reply);
    const start = now();
    core.ownerSays(query, "手机");
    const answer = last(), saved = now() - start;
    const onFeed = visible(answer), feed = now() - start;
    expect(answer).toMatch(/^#49 .*还没交回/);
    expect(onFeed).toBe(true);
    expect(x.sent).toHaveLength(count);
    expect(core.loop.contextStatus().state).toBe(hang ? "preparing" : "idle");
    expect(store.all("select 1 from jobs where state='running'")).toHaveLength(3);
    const before = now();
    await x.talk(text);
    const ordinary = now() - before;
    expect(x.sent).toHaveLength(count + 1);
    const { first, began, finished } = x.timing();
    expect(first).toBeGreaterThanOrEqual(began);
    expect(finished).toBeGreaterThanOrEqual(first);
    expect(last()).toBe("已记下");
    expect(store.all("select id from conversation where how='reply' and text in (?,?)", answer, "已记下")).toHaveLength(2);
    expect(store.all("select id from inbox where body in (?,?) and state='done' and read_at is not null", query, text)).toHaveLength(2);
    if (hang) expect(store.get("select text from journal where kind='context' and status='drop'")?.text).toContain('"why":"owner"');
    for (const job of reviews) { main.add(say("")); job.finish(true, "复查结束"); }
    await core.idle();
    expect(store.all("select 1 from inbox where who='result' and state='done' and read_at is not null")).toHaveLength(3);
    expect(store.all("select 1 from grants")).toEqual([]);
    expect(store.all("select 1 from jobs")).toHaveLength(3);
    expect(core.inbox.unfinished()).toBe(0);
    return { saved, feed, ordinary, modelStart: began - before, first: first - before, finished: finished - before, count };
  } finally { x.dispose(); }
}

test("R47 真实单调时钟配对测量，进度先落库，普通消息不等待慢摘要，三路评审回信都读完", async () => {
  const ordinary: number[] = [], baseline: number[] = [], progress: number[] = [], control: number[] = [], extra: number[] = [];
  const feed: number[] = [], first: number[] = [], model: number[] = [], finished: number[] = [];
  const failures: string[] = [];
  for (let i = 0; i < 100; i++) try {
    // 交替先后，避免总让同一边占首次加载的开销。不去掉最慢样本。
    const start = await measure(i % 2 ? "hang" : "off"), next = await measure(i % 2 ? "off" : "hang");
    const [off, on] = i % 2 ? [next, start] : [start, next];
    expect(on.count).toBe(off.count);
    control.push(off.saved); progress.push(on.saved); feed.push(on.feed);
    ordinary.push(on.ordinary); baseline.push(off.ordinary); extra.push(on.ordinary - off.ordinary);
    first.push(on.first); model.push(on.modelStart); finished.push(on.finished);
  } catch (error) {
    failures.push(`第 ${i + 1} 对：${String(error).slice(0, 250)}`);
  }
  if (failures.length) console.error("R47 配对失败", failures.length, "超时", failures.filter(one => one.includes("处理超时")).length, failures.slice(0, 3));
  // 任何缺失或超时都使本次测量无效，不能只拿剩下的样本算分位数。
  expect(failures).toHaveLength(0);
  expect(progress).toHaveLength(100);
  report("R47 毫秒", { failures: failures.length, timeouts: failures.filter(one => one.includes("处理超时")).length, progress: stats(progress), control: stats(control), feed: stats(feed), ordinary: stats(ordinary),
    baseline: stats(baseline), extra: stats(extra), modelStart: stats(model), first: stats(first), finished: stats(finished) });
  expect(stats(progress).p95).toBeLessThanOrEqual(1_000);
  expect(stats(extra).p95).toBeLessThanOrEqual(2_000);
}, 180_000);
