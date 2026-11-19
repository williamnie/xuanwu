import type { ChatEvalRunResult, ChatEvalTurnResult } from "./chatEvalRun.ts";

/** 把一次评测写成 Markdown；给了基线就逐回合对比通过与否、工具次数、耗时、输入 token。 */
export function renderChatEvalReport(run: ChatEvalRunResult, baseline?: ChatEvalRunResult): string {
  const { summary } = run;
  const lines = [
    `# 对话评测 ${run.started_at}`,
    "",
    `模型：${run.model || "未知"}`,
    `用例 ${summary.cases_passed}/${summary.cases} 通过；回合 ${summary.turns_passed}/${summary.turns} 通过；检查项失败 ${summary.checks_failed}/${summary.checks}`,
    ...(baseline ? [`基线：${baseline.started_at}（用例 ${baseline.summary.cases_passed}/${baseline.summary.cases}，回合 ${baseline.summary.turns_passed}/${baseline.summary.turns}）`] : []),
    "",
    "| 用例 | 回合 | 结果 | 工具次数 | 耗时(秒) | 峰值输入 token | 没通过的检查 |",
    "|---|---|---|---|---|---|---|"
  ];
  const previous = new Map(baseline?.cases.flatMap((item) => item.turns.map((turn, index) => [`${item.id}#${index}`, turn] as const)) ?? []);
  for (const item of run.cases) {
    item.turns.forEach((turn, index) => {
      const before = previous.get(`${item.id}#${index}`);
      const failed = turn.checks.filter((check) => !check.ok).map((check) => `${check.name}（${check.detail}）`).join("；");
      lines.push(`| ${item.id} | ${index + 1} | ${mark(turn, before)} | ${delta(turn.observation.tools.length, before?.observation.tools.length)} | ${delta(Math.round(turn.observation.seconds), before ? Math.round(before.observation.seconds) : undefined)} | ${delta(peak(turn), before ? peak(before) : undefined)} | ${escape(failed) || "—"} |`);
    });
  }
  lines.push("", "## 每个回合的细节", "");
  for (const item of run.cases) {
    lines.push(`### ${item.id}：${item.title}`, "", `来源：${item.origin}`, "");
    item.turns.forEach((turn, index) => {
      lines.push(
        `**回合 ${index + 1}** ${turn.pass ? "通过" : "没通过"}`,
        "",
        `> ${turn.say}`,
        "",
        `工具：${turn.observation.tools.map((call) => call.tool).join(" → ") || "（没有）"}`,
        "",
        "回复：",
        "",
        ...(turn.observation.error ? [`（出错：${turn.observation.error}）`] : []),
        ...quote(turn.observation.answer || "（空）"),
        ""
      );
    });
  }
  return `${lines.join("\n")}\n`;
}

function mark(turn: ChatEvalTurnResult, before?: ChatEvalTurnResult): string {
  const now = turn.pass ? "通过" : "没通过";
  if (!before || before.pass === turn.pass) return now;
  return turn.pass ? `${now}（原没通过）` : `${now}（原通过）`;
}

function delta(now: number, before?: number): string {
  if (before === undefined || before === now) return String(now);
  return `${now}（原 ${before}）`;
}

function peak(turn: ChatEvalTurnResult): number {
  return Math.max(0, ...turn.observation.inputTokens);
}

function escape(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

function quote(text: string): string[] {
  return text.split("\n").map((line) => `> ${line}`);
}
