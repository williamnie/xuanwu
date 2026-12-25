/**
 * 用真模型跑考题。用法：
 *   TZ=Asia/Shanghai bun run src/core/exam/run.ts <关> --model gpt-6.2-sol --reps 1 [--only stars,speaking] [--recheck on|off] [--sorter 模型|off] [--thinking low|medium|high]
 * 走本机 Codex 的 ChatGPT 登录。同时最多 3 个模型请求。被限流就读一次真实的已用百分比：没用完等一会儿重跑那题，真用完才停，不换接口。逐次记录写到 ~/.xuanwu/core-exam/。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { type Brain, codexBrain, type Used } from "../model.ts";
import { modelSorter } from "../packages/sorter.ts";
import { reallyAskedBy } from "../reallyAsked.ts";
import { COWORKER } from "./coworker.ts";
import { CROSSDAY } from "./crossday.ts";
import { DAILY } from "./daily.ts";
import { HANDS } from "./hands.ts";
import { NOTICE } from "./notice.ts";
import { rig } from "./sim.ts";
import { Stage } from "./stage.ts";
import type { Case, Check } from "./types.ts";

const SETS: Record<string, Case[]> = { crossday: CROSSDAY, hands: HANDS, daily: DAILY, coworker: COWORKER, notice: NOTICE };
const [set, ...rest] = process.argv.slice(2);
const option = (name: string, fallback: string) => { const i = rest.indexOf(`--${name}`); return i < 0 ? fallback : rest[i + 1]; };
const model = option("model", "gpt-6.2-sol");
const thinking = option("thinking", "low") as Brain["thinking"];
const recheck = option("recheck", "off") === "on";
const sortBy = option("sorter", "gpt-6.2-sol");
const reps = Number(option("reps", "1"));
const only = option("only", "").split(",").filter(Boolean);
if (process.env.TZ !== "Asia/Shanghai") throw new Error("请带上 TZ=Asia/Shanghai，考题里的时间按这个时区写");
const cases = (SETS[set] ?? []).filter(item => !only.length || only.includes(item.id));
if (!cases.length) throw new Error(`没有这组考题：${set}`);

const out = join(homedir(), ".xuanwu/core-exam", `${new Date().toLocaleString("sv").replace(/[: ]/g, "-")}-${set}-${model}${thinking === "low" ? "" : `-${thinking}`}${recheck ? "-recheck" : ""}-${process.pid}`);
mkdirSync(out, { recursive: true });
let limit = "";
let throttled = 0;
const LIMITED = /usage limit|rate.?limit|quota|429/i;

/** 主人定的：同时最多 3 个模型请求，核对那次也算在内（completeSimple 里面就是走 streamSimple，只包一层）。 */
const SLOTS = 3;
let busy = 0;
const waiting: Array<() => void> = [];
async function slot<T>(work: () => Promise<T>): Promise<T> {
  if (busy >= SLOTS) await new Promise<void>(resolve => waiting.push(resolve)); else busy++;
  try { return await work(); } finally { const next = waiting.shift(); if (next) next(); else busy--; }
}
function lineUp(brain: Brain): void {
  const { runtime } = brain;
  const stream = runtime.streamSimple.bind(runtime);
  runtime.streamSimple = (...args) => {
    const out = createAssistantMessageEventStream();
    void slot(async () => { for await (const event of stream(...args)) out.push(event); });
    return out;
  };
}
/** Pi 把所有 429 都说成“到上限”，这里直接读服务端报的本周已用百分比。 */
async function weekUsed(): Promise<number> {
  const brain = await codexBrain(model, out, thinking);
  let used = NaN;
  await brain.runtime.completeSimple(brain.model, { systemPrompt: "只回一个字", messages: [{ role: "user", content: "好", timestamp: Date.now() }] } as never,
    { transport: "sse", onResponse: (response: { headers: Record<string, string> }) => { used = Number(response.headers["x-codex-primary-used-percent"] ?? NaN); } } as never).catch(() => undefined);
  return used;
}
type Result = { id: string; rep: number; blocked: string[]; checks: Check[]; used: Used; seconds: number };
const results: Result[] = [];

async function once(item: Case, rep: number): Promise<void> {
  const used: Used = { input: 0, cached: 0, output: 0, calls: 0 };
  const trace: string[] = [];
  const started = Date.now();
  let held = false;
  const brain = await codexBrain(model, out, thinking);
  lineUp(brain);
  const meter = brain.runtime.streamSimple.bind(brain.runtime);
  brain.runtime.streamSimple = (...args) => {
    const stream = meter(...args);
    void stream.result().then(m => { used.input += m.usage.input + m.usage.cacheWrite; used.cached += m.usage.cacheRead; used.output += m.usage.output; if (m.usage.totalTokens) used.calls++; }, () => undefined);
    return stream;
  };
  const helper = sortBy === "off" ? undefined : await codexBrain(sortBy, out);
  if (helper) lineUp(helper);
  const table = rig(item.start, item.world, brain, {
    sorter: helper && modelSorter(helper),
    reallyAsked: recheck ? reallyAskedBy(brain) : undefined,
    onModelError: why => { trace.push(`模型出错：${why}`); if (LIMITED.test(why)) held = true; },
    onTool: (at, name, args, answer) => trace.push(`${at.toLocaleString("sv")} ${name} ${JSON.stringify(args)} → ${answer}`),
  });
  let checks: Check[];
  const stage = new Stage(table);
  try { checks = await item.run(table.sim, stage); } catch (error) { checks = [{ name: "跑到底", ok: false, detail: error instanceof Error ? error.stack : String(error) }]; }
  const store = table.core().store;
  const dump = Object.fromEntries(["conversation", "inbox", "todos", "alarms", "grants"].map(name => [name, store.all(`select * from ${name} order by id`)]));
  if (held) {
    table.dispose();
    throttled++;
    const percent = await weekUsed();
    console.log(`… ${item.id} #${rep} 被限流，本周已用 ${percent}%，这次不算，重跑`);
    if (percent >= 100 || throttled > 20) { limit = `本周已用 ${percent}%，被限流 ${throttled} 次`; return; }
    await Bun.sleep(30_000);
    queue.push(() => once(item, rep));
    return;
  }
  const result = { id: item.id, rep, blocked: stage.blocked(), checks, used, seconds: Math.round((Date.now() - started) / 1000) };
  results.push(result);
  writeFileSync(join(out, `${item.id}-${rep}.json`), JSON.stringify({ ...result, trace, dump }, null, 1));
  table.dispose();
  if (rest.includes("--quiet") && checks.every(check => check.ok) && !result.blocked.length) return;
  const bad = checks.filter(check => !check.ok);
  console.log(`${bad.length ? "✗" : "✓"} ${item.id} #${rep} ${result.seconds}s ${used.calls} 次调用 ${used.input}+${used.cached} 缓存/${used.output}`);
  if (result.blocked.length) console.log(`    核对拦下：${result.blocked.join("；")}`);
  for (const check of bad) console.log(`    没过：${check.name} — ${check.detail ?? ""}`);
}

const queue = Array.from({ length: reps }, (_, rep) => cases.map(item => () => once(item, rep + 1))).flat();
await Promise.all(Array.from({ length: SLOTS }, async () => { while (queue.length && !limit) await queue.shift()!(); }));
const total = results.reduce((sum, r) => ({ input: sum.input + r.used.input, cached: sum.cached + r.used.cached, output: sum.output + r.used.output, calls: sum.calls + r.used.calls }), { input: 0, cached: 0, output: 0, calls: 0 });
console.log(`\n${set} ${model} 思考：${thinking} 核对：${recheck ? "有" : "没有"}`);
for (const item of cases) console.log(`${item.hands ? "手 " : "   "}${item.id.padEnd(24)} ${results.filter(r => r.id === item.id).sort((a, b) => a.rep - b.rep).map(r => r.checks.every(c => c.ok) ? "✓" : "✗").join(" ")}`);
console.log(`被限流重跑：${throttled} 次；本周已用 ${await weekUsed()}%`);
console.log(`用量：${total.calls} 次调用，输入 ${total.input}，缓存输入 ${total.cached}，输出 ${total.output}`);
writeFileSync(join(out, "summary.json"), JSON.stringify({ set, model, results, total }, null, 1));
if (limit) { console.log(`停下了：${limit}`); process.exit(2); }
