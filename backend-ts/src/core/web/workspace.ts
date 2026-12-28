import type { BoardIssue, Status } from "../packages/issues/issues.ts";
import { projectRoute } from "./projectScope.ts";
import { issueNumber } from "../packages/issues/number.ts";
import type { ProjectRow } from "../packages/projects/projects.ts";

export function dockMode(page: string, item: string) {
  if (page === "home" || page === "chat") return page;
  if (page === "projects" && projectRoute(item)) return "project";
  return page === "issues" && /^\d+$/.test(item) && Number(item) > 0 ? "issue" : "float";
}

export type SheetTab = "result" | "runs" | "body" | "history";
export function sheetTab(status: Status, content: Record<Exclude<SheetTab, "body">, boolean>, chosen?: SheetTab): SheetTab {
  if (chosen && (chosen === "body" || content[chosen])) return chosen;
  if (status === "doing" && content.runs) return "runs";
  return content.result ? "result" : content.runs ? "runs" : "body";
}

/** 只用当前快照，不把项目名、任务标题送给外部搜索。 */
export function workspaceMatches(query: string, issues: Pick<BoardIssue, "id" | "title" | "project">[], projects: Pick<ProjectRow, "id" | "name" | "hidden">[]) {
  const word = query.trim().toLowerCase(), id = issueNumber(word);
  return [
    ...issues.filter(one => id !== undefined ? one.id === id : [one.title, one.project].some(text => text.toLowerCase().includes(word)))
      .map(one => ({ path: `issues/${one.id}`, title: one.title, meta: `#${one.id} · ${one.project}` })),
    ...projects.filter(one => !one.hidden && one.name.toLowerCase().includes(word))
      .map(one => ({ path: `projects/${one.id}`, title: one.name, meta: "" })),
  ];
}
