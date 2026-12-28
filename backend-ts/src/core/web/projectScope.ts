import type { BoardIssue } from "../packages/issues/issues.ts";

export const projectTabs = ["overview", "board", "sessions", "profile", "settings"] as const;
export type ProjectTab = typeof projectTabs[number];

export function projectRoute(item: string) {
  const [id, name = "overview", ...rest] = item.split("/");
  const tab = projectTabs.find(key => key === name);
  if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)) || !tab || rest.length) return;
  return { id: Number(id), tab };
}

export function projectGroups<T extends Pick<BoardIssue, "projectId" | "status" | "at">>(id: number, issues: T[]) {
  const rows = issues.filter(one => one.projectId === id).sort((a, b) => b.at - a.at);
  return {
    waiting: rows.filter(one => one.status === "needs_user"),
    running: rows.filter(one => one.status === "doing" || one.status === "queued"),
    planned: rows.filter(one => one.status === "triage"),
    delivered: rows.filter(one => one.status === "done").slice(0, 3),
  };
}

export function projectSessions<T extends { project_id?: number }>(id: number, rows: T[]) {
  return rows.filter(one => one.project_id === id);
}

/** 复用项目插件的 @ 点名，原消息里已经明确点名就不再补。 */
export function projectMessage(name: string, text: string) {
  const mention = "@" + name;
  if (text.split(/\s+/).some(word => word.toLowerCase() === mention.toLowerCase())) return text;
  return text ? mention + " " + text : mention;
}

/** 仓库地址是去凭据的 host/path，环境说明可能是 Markdown 或普通文字。 */
export function projectLinks(remote: string | null, envs = "") {
  const links = new Map<string, { href: string; label: string }>();
  function add(raw: string, label: string) {
    try {
      const url = new URL(raw);
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || links.has(url.href)) return;
      links.set(url.href, { href: url.href, label: label || url.host });
    } catch { /* 无效地址留在原文里。 */ }
  }
  if (remote && !remote.includes("://") && remote.includes("/")) add("https://" + remote, "");
  for (const line of envs.split("\n")) {
    for (const hit of line.matchAll(/https?:\/\/[^\s<>"'\])，。；、]+/giu)) {
      const label = line.slice(0, hit.index).replace(/^[\s*#\[\-]+|[\s\](:：]+$/gu, "");
      add(hit[0], label.length <= 32 && !label.includes("://") ? label : "");
    }
  }
  return [...links.values()];
}
