#!/usr/bin/env bun
/**
 * 玄武对话评测：对真实 hub 跑 src/pi/evals/chatEvalCases.ts 里的用例，按期望判分，写 JSON 和 Markdown 报告。
 *
 *   XUANWU_HUB_URL=http://<hub>:3008 XUANWU_HUB_TOKEN=<token> \
 *     bun scripts/chat-eval.ts [--case <id>[,<id>…]] [--out <目录>] [--baseline <上次的 result.json>]
 *
 * - 地址、令牌只从环境变量读，不写进仓库，也不打印。
 * - 每个用例用固定对话 chat-eval-<id>，开跑前重置成空历史；不碰手机和 IM 的对话。
 * - 用例只用不改数据的问法；玄武仍按授权调用工具，写操作照常过 Action Gate，评测会把它记成没通过。
 * - 结果默认写到 ~/.xuanwu/chat-eval/<时间>/（result.json、report.md），里面有收件箱的真实内容，不要提交。
 * - 退出码：0 全部通过，1 有没通过的，2 用法或网络错误。
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CHAT_EVAL_CASES } from "../src/pi/evals/chatEvalCases.ts";
import { renderChatEvalReport } from "../src/pi/evals/chatEvalReport.ts";
import { runChatEval, type ChatEvalRunResult } from "../src/pi/evals/chatEvalRun.ts";

const hub = (process.env.XUANWU_HUB_URL ?? "").replace(/\/+$/, "");
const token = process.env.XUANWU_HUB_TOKEN ?? "";
const args = process.argv.slice(2);
const flag = (name: string) => { const index = args.indexOf(`--${name}`); return index >= 0 ? args[index + 1] ?? "" : ""; };
if (!hub) {
  console.error("用法：XUANWU_HUB_URL=… XUANWU_HUB_TOKEN=… bun scripts/chat-eval.ts [--case id,id] [--out 目录] [--baseline result.json]");
  process.exit(2);
}
const only = new Set(flag("case").split(",").map((id) => id.trim()).filter(Boolean));
const cases = only.size ? CHAT_EVAL_CASES.filter((item) => only.has(item.id)) : CHAT_EVAL_CASES;
if (cases.length === 0) {
  console.error(`没有这些用例：${[...only].join(", ")}。可用：${CHAT_EVAL_CASES.map((item) => item.id).join(", ")}`);
  process.exit(2);
}
// 结果里有收件箱的真实内容（人名、消息摘要），默认放本机 ~/.xuanwu/chat-eval/，不要提交进仓库。
const out = flag("out") || join(homedir(), ".xuanwu", "chat-eval", new Date().toISOString().replace(/[:.]/g, "-"));
let baseline: ChatEvalRunResult | undefined;
try {
  if (flag("baseline")) baseline = JSON.parse(readFileSync(flag("baseline"), "utf8")) as ChatEvalRunResult;
  const run = await runChatEval({
    cases, hub, token,
    onTurn: (id, index, result) => console.log(`${result.pass ? "✓" : "✗"} ${id} #${index + 1}  ${result.observation.tools.length} 个工具  ${result.observation.seconds.toFixed(0)}s`)
  });
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "result.json"), `${JSON.stringify(run, null, 2)}\n`);
  writeFileSync(join(out, "report.md"), renderChatEvalReport(run, baseline));
  const { summary } = run;
  console.log(`\n用例 ${summary.cases_passed}/${summary.cases} 通过，回合 ${summary.turns_passed}/${summary.turns} 通过。报告：${join(out, "report.md")}`);
  process.exit(summary.cases_passed === summary.cases ? 0 : 1);
} catch (error) {
  console.error(`评测失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}
