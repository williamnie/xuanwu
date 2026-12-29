import { ui } from "./ui.ts";
import type { BoardIssue } from "../../../backend-ts/src/core/packages/issues/issues.ts";
import type { State } from "../../../backend-ts/src/core/web/state.ts";

type TaskLink = { title: string; path: string; label: string; icon: string };

export function helperLabel(kind: string) {
  return kind === "code_look" ? ui("只读调查", "Read-only review") : kind === "agent" ? ui("辅助任务", "Helper task") : "";
}

/** 执行器退出后，核实仍在原来的 Issue 上继续。只凭编号合并，不能按标题猜。 */
export function relatedTasks(jobs: State["jobs"], issues: BoardIssue[]): TaskLink[] {
  const active = new Set(jobs.map((job) => job.ref));
  const linked = new Set<string>();
  const rows: TaskLink[] = [];
  for (const issue of issues) {
    if (issue.status !== "doing" && issue.status !== "needs_user") continue;
    if (issue.job) linked.add(issue.job);
    const waiting = issue.status === "needs_user";
    const state = waiting ? ui("等你处理", "Needs you") : issue.job && active.has(issue.job) ? issue.agent || ui("执行中", "Running")
      : /验收|核实|复查/.test(issue.note) ? ui("验收中", "Verifying") : ui("跟进中", "Following up");
    rows.push({ title: issue.title, path: "issues/" + issue.id, label: issue.ref + " · " + state,
      icon: waiting ? "message-circle-more" : "square-kanban" });
  }
  for (const job of jobs) {
    if (linked.has(job.ref) || !/code|agent/i.test(job.kind)) continue;
    const helper = helperLabel(job.kind);
    rows.push({ title: job.task, path: "focus/" + job.ref, label: helper || ui("执行中", "Running"),
      icon: helper ? "search" : "square-terminal" });
  }
  return rows;
}
