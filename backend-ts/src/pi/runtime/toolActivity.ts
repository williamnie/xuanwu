import { redactSensitiveText } from "../../util/redact.ts";

/**
 * 对话里「玄武在调什么工具」的一条记录：网页和手机都只显示名字和一句参数摘要，
 * 完整参数和输出不出现在对话里（可能很长，也可能有敏感内容）。
 */
export type ToolActivity = { id: string; name: string; label: string; state: "running" | "done" | "error" };

const LABEL_MAX = 80;
/** 摘要优先取这些参数：最能说明「在查什么 / 做什么」。 */
const LABEL_KEYS = ["query", "q", "title", "issue_id", "issueId", "id", "command", "path", "url", "name", "project_id", "action", "text", "prompt"];

/** 一句参数摘要：取最能说明用途的那个参数，脱敏、压成一行、截断。 */
export function toolActivityLabel(args: unknown): string {
  if (args === null || args === undefined) return "";
  if (typeof args !== "object") return clip(String(args));
  const record = args as Record<string, unknown>;
  for (const key of LABEL_KEYS) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") return clip(value);
    if (typeof value === "number") return clip(`${key} ${value}`);
  }
  const first = Object.values(record).find(value => typeof value === "string" && value.trim() !== "");
  if (typeof first === "string") return clip(first);
  const json = JSON.stringify(record);
  return json === "{}" ? "" : clip(json);
}

function clip(value: string): string {
  const line = redactSensitiveText(value).replace(/\s+/g, " ").trim();
  return line.length > LABEL_MAX ? `${line.slice(0, LABEL_MAX - 1)}…` : line;
}

/** 把一条开始 / 结束事件合进列表：开始时追加，结束时只改状态（摘要沿用开始时的）。 */
export function mergeToolActivity(list: ToolActivity[], tool: ToolActivity): ToolActivity[] {
  const index = list.findIndex(item => item.id === tool.id);
  if (index < 0) return [...list, tool];
  const next = [...list];
  next[index] = { ...next[index]!, state: tool.state, label: next[index]!.label || tool.label };
  return next;
}
