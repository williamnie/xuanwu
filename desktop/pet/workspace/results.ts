import { ui } from "./ui.ts";
import type { Delivered } from "../../../backend-ts/src/core/web/homeRows.ts";

export function resultLink(result: Delivered, todo?: { sessionTask?: boolean; takeover?: boolean }) {
  if (result.issue) return { label: ui("任务", "Task"), icon: "square-kanban", path: "issues/" + result.issue };
  if (result.review) return { label: ui("评审", "Review"), icon: "shield-check", path: "review/" + encodeURIComponent(result.review) };
  const id = result.ref.slice(1);
  if (result.watch) return { label: ui("跟进", "Follow-up"), icon: "clock-3", path: "followup/" + id };
  if (todo?.takeover) return { label: ui("接手", "Takeover"), icon: "code-xml", path: "takeover/" + id };
  if (todo?.sessionTask) return { label: ui("会话", "Session"), icon: "square-terminal", path: "watch/" + id };
  return { label: ui("待办", "To-do"), icon: "list-checks", path: "home/" + result.ref };
}
