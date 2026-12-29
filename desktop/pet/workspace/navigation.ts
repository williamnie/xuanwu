import type { AppAgentSessionSummary } from "../../../backend-ts/src/app/appSessionContract.ts";
import { matchesSession, targetOf } from "./agentList.ts";

type Candidate = Pick<AppAgentSessionSummary, "id" | "subject_key" | "title" | "summary" | "project" | "machine" | "agent">;

// 左上角退出设置时，跳过组内浏览过的页面，回到最初的项目或会话。
export function settingsDepth(from: string, to: string, previous = 0) {
  if (!to.startsWith("settings/")) return 0;
  return from.startsWith("settings/") ? (previous ? previous + 1 : 0) : 1;
}

export function sessionPath(id: string, sessions?: Candidate[]) {
  if (!id || (sessions && !sessions.some((s) => s.id === id || targetOf(s) === id))) return "remote";
  return "remote/" + encodeURIComponent(id);
}

export function matchSessions<T extends Candidate>(query: string, sessions: T[]) {
  const words = query.trim().toLowerCase();
  return words ? sessions.filter(s => matchesSession(s, words)) : [];
}
