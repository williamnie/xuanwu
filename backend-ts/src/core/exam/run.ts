/**
 * 用真模型跑考题。用法：
 *   TZ=Asia/Shanghai bun run src/core/exam/run.ts <关> --model gpt-6.2-sol --reps 1 [--only stars,speaking] [--jobs 4] [--recheck on|off]
 * 走本机 Codex 的 ChatGPT 登录。撞到订阅上限立刻停，不换接口。逐次记录写到 ~/.xuanwu/core-exam/。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { codexBrain, type Used } from "../model.ts";
import { reallyAskedBy } from "../reallyAsked.ts";
import { CROSSDAY } from "./crossday.ts";
import { HANDS } from "./hands.ts";
import { rig } from "./sim.ts";
import { Stage } from "./stage.ts";
import type { Case, Check } from "./types.ts";

const SETS: Record<string, Case[]> = { crossday: CROSSDAY, hands: HANDS };
const [set, ...rest] = process.argv.slice(2);
const option = (name: string, fallback: string) => { const i = rest.indexOf(`--${name}`); return i < 0 ? fallback : rest[i + 1]; };
const model = option("model", "gpt-6.2-sol");
const recheck = option("recheck", "off") === "on";
const reps = Number(option("reps", "1"));
const jobs = Number(option("jobs", "4"));
const only = option("only", "").split(",").filter(Boolean);
if (process.env.TZ !== "Asia/Shanghai") throw new Error("请带上 TZ=Asia/Shanghai，考题里的时间按这个时区写");
const cases = (SETS[set] ?? []).filter(item => !only.length || only.includes(item.id));
if (!cases.length) throw new Error(`没有这组考题：${set}`);

const out = join(homedir(), ".xuanwu/core-exam", `${new Date().toLocaleString("sv").replace(/[: ]/g, "-")}-${set}-${model}${recheck ? "-recheck" : ""}-${process.pid}`);
mkdirSync(out, { recursive: true });
let limit = "";
type Result = { id: string; rep: number; blocked: string[]; checks: Check[]; used: Used; seconds: number };
const results: Result[] = [];

async function once(item: Case, rep: number): Promise<void> {
  const used: Used = { input: 0, cached: 0, output: 0, calls: 0 };
  const trace: string[] = [];
  const started = Date.now();
  const brain = await codexBrain(model, out);
  const meter = brain.runtime.streamSimple.bind(brain.runtime);
  brain.runtime.streamSimple = (...args) => {
    const stream = meter(...args);
    void stream.result().then(m => { used.input += m.usage.input + m.usage.cacheWrite; used.cached += m.usage.cacheRead; used.output += m.usage.output; if (m.usage.totalTokens) used.calls++; }, () => undefined);
    return stream;
  };
  const table = rig(item.start, item.world, brain, {
    reallyAsked: recheck ? reallyAskedBy(brain) : undefined,
    onModelError: why => { trace.push(`模型出错：${why}`); if (/usage limit|rate.?limit|quota|429/i.test(why)) limit = why; },
    onTool: (at, name, args, answer) => trace.push(`${at.toLocaleString("sv")} ${name} ${JSON.stringify(args)} → ${answer}`),
  });
  let checks: Check[];
  const stage = new Stage(table);
  try { checks = await item.run(table.sim, stage); } catch (error) { checks = [{ name: "跑到底", ok: false, detail: error instanceof Error ? error.stack : String(error) }]; }
  const store = table.core().store;
  const dump = Object.fromEntries(["conversation", "inbox", "todos", "alarms", "grants"].map(name => [name, store.all(`select * from ${name} order by id`)]));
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
await Promise.all(Array.from({ length: jobs }, async () => { while (queue.length && !limit) await queue.shift()!(); }));
const total = results.reduce((sum, r) => ({ input: sum.input + r.used.input, cached: sum.cached + r.used.cached, output: sum.output + r.used.output, calls: sum.calls + r.used.calls }), { input: 0, cached: 0, output: 0, calls: 0 });
console.log(`\n${set} ${model} 核对：${recheck ? "有" : "没有"}`);
for (const item of cases) console.log(`${item.hands ? "手 " : "   "}${item.id.padEnd(24)} ${results.filter(r => r.id === item.id).sort((a, b) => a.rep - b.rep).map(r => r.checks.every(c => c.ok) ? "✓" : "✗").join(" ")}`);
console.log(`用量：${total.calls} 次调用，输入 ${total.input}，缓存输入 ${total.cached}，输出 ${total.output}`);
writeFileSync(join(out, "summary.json"), JSON.stringify({ set, model, results, total }, null, 1));
if (limit) { console.log(`停下了，订阅到上限：${limit}`); process.exit(2); }
