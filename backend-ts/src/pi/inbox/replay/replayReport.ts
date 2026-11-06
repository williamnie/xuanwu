/**
 * 回放结果的文字报告（从 replayMetrics.ts 拆出）。
 */
import type { SourceEventLine } from "../sourceEvent.ts";
import { TRIAGE_CONCLUSIONS, type SegmentLabel } from "./labelSheet.ts";
import { cutReplaySegments, type ReplaySegment } from "./segments.ts";
import type { ReplayMetrics } from "./replayMetrics.ts";

/** Markdown report: one column per variant, rows in the order of the §10.3 table. */
export function renderReplayReport(metrics: ReplayMetrics[]): string {
  const header = `| 指标 | 门禁 | ${metrics.map((item) => item.variant).join(" | ")} |`;
  const divider = `| --- | --- | ${metrics.map(() => "---").join(" | ")} |`;
  const row = (name: string, gate: string, cell: (item: ReplayMetrics) => string) =>
    `| ${name} | ${gate} | ${metrics.map(cell).join(" | ")} |`;
  const pct = (value: number | null) => value === null ? "n/a" : `${(value * 100).toFixed(1)}%`;
  const num = (value: number | null | undefined, digits = 2) => value === null || value === undefined ? "n/a" : String(Number(value.toFixed(digits)));
  const lines = [
    "# 分拣回放评测（TD-1 10.3）",
    "",
    "门禁列只是 10.3 的目标值，是否通过由人工 Issue 判定。",
    "",
    header,
    divider,
    row("针对本人的错误结论", "0", (item) => String(item.self_errors)),
    row("项目归属错误", "0", (item) => item.project_errors === null ? "n/a" : `${item.project_errors}（查 ${item.project_checked}）`),
    row("重复结论", "低于朱雀，目标 0", (item) => String(item.duplicates)),
    row("覆盖率", "100%", (item) => `${pct(item.coverage.rate)}（${item.coverage.covered}/${item.coverage.total}）`),
    row("结论准确率", "记录", (item) => `${pct(item.accuracy.rate)}（${item.accuracy.correct}/${item.accuracy.total}）`),
    row("回复误报", "记录", (item) => String(item.reply_false_positives)),
    row("本人已处理（self_handled）判 ignore", "记录", (item) => `${item.self_handled.correct}/${item.self_handled.total}`),
    row("每条消息模型调用", "记录（朱雀每批 2.2）", (item) => num(item.usage?.calls_per_message)),
    row("每条消息 token", "记录", (item) => num(item.usage?.tokens_per_message, 0)),
    row("平均等待（秒）", "记录", (item) => num(item.wait_sec.mean, 1)),
    row("P90 等待（秒）", "记录", (item) => num(item.wait_sec.p90, 1)),
    "",
    "## 混淆矩阵（行：标注；列：预测）",
    ""
  ];
  for (const item of metrics) {
    const predicted = [...new Set(Object.values(item.confusion).flatMap((rowValue) => Object.keys(rowValue)))].sort();
    lines.push(`### ${item.variant}`, "");
    if (predicted.length === 0) { lines.push("（无标注）", ""); continue; }
    lines.push(`| 标注 \\ 预测 | ${predicted.join(" | ")} |`, `| --- | ${predicted.map(() => "---").join(" | ")} |`);
    for (const [label, values] of Object.entries(item.confusion).sort()) {
      lines.push(`| ${label} | ${predicted.map((key) => String(values[key] ?? 0)).join(" | ")} |`);
    }
    lines.push("");
  }
  const notes = metrics.filter((item) => item.notes.length > 0);
  if (notes.length > 0) {
    lines.push("## 说明", "");
    for (const item of notes) for (const note of item.notes) lines.push(`- ${item.variant}：${note}`);
    lines.push("");
  }
  return lines.join("\n");
}
