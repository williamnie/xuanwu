import { Refused } from "../../turn.ts";
import type { Draft } from "./book.ts";

export interface ManualIssue { files?: string[]; project: string; goal: string; title?: string; agent?: string; machine?: string; queue?: boolean }

/** 网页只收主人写的目标和执行选项。 */
export function manualDraft(input: Record<string, unknown>, here: string): Draft {
  for (const [key, value] of Object.entries(input)) {
    if (!["act", "project", "goal", "title", "agent", "machine", "queue"].includes(key) || typeof value !== (key === "queue" ? "boolean" : "string")) throw new Refused(`新建 Issue 的 ${key} 没写对`);
  }
  const { project, goal, title, agent, machine } = input as Partial<ManualIssue>;
  if (!project?.trim()) throw new Refused("请选择项目或填写目录");
  if (!goal?.trim()) throw new Refused("请写下要做的事和验收标准");
  const text = goal.trim(), first = [...text.split(/\r?\n/, 1)[0].trim()];
  const heading = title?.trim() || (first.length > 50 ? first.slice(0, 49).join("") + "…" : first.join(""));
  const target = machine?.trim() || (/^[~/]/.test(project.trim()) ? here : undefined);
  return { project, title: heading, body: /验收|acceptance/i.test(text) ? text : `## 目标与验收标准\n${text}`, agent, machine: target };
}
