import type { Delivered } from "../../../backend-ts/src/core/web/homeRows.ts";

export function resultLink(result: Delivered, todo?: { sessionTask?: boolean; takeover?: boolean }) {
  if (result.issue) return { label: "任务", icon: "square-kanban", path: "issues/" + result.issue };
  if (result.review) return { label: "评审", icon: "shield-check", path: "review/" + encodeURIComponent(result.review) };
  const id = result.ref.slice(1);
  if (result.watch) return { label: "跟进", icon: "clock-3", path: "followup/" + id };
  if (todo?.takeover) return { label: "接手", icon: "code-xml", path: "takeover/" + id };
  if (todo?.sessionTask) return { label: "会话", icon: "square-terminal", path: "watch/" + id };
  return { label: "待办", icon: "list-checks", path: "home/" + result.ref };
}
