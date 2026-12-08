/**
 * ADR-XW-0102 §4.2：分拣时挑出"你最近自己在做的"里和这段对话可能有关的几条。
 *
 * 这里只做粗筛（人、项目、关键词），给模型看候选；真正是否相关、是否已经做完由分拣模型判断，
 * 而且最终要问用户（§4.3），所以宁可多给一两条，不在这里下结论。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { listOwnSessionSummaries, type OwnSessionSummary } from "./ownSessionStore.ts";
import { bt } from "../../i18n/text.ts";

export const OWN_SESSION_CONTEXT_HOURS = 72;
export const OWN_SESSION_CONTEXT_LIMIT = 6;
const STATUS_TEXT = () => ({ in_progress: bt("b.pi.ownSessions.ownSessionRelevance.1"), done: bt("b.pi.ownSessions.ownSessionRelevance.2"), blocked: bt("b.pi.ownSessions.ownSessionRelevance.3") } as const);
const STOP_WORDS = new Set(["http", "https", "www", "com", "the", "and", "dev", "app"]);

export type OwnSessionContextRef = { ref: string; session_key: string };

function nameVariants(name: string): string[] {
  const trimmed = name.trim();
  return [...new Set([trimmed, ...(trimmed.match(/[\p{Script=Han}]+/gu) ?? [])])].filter(Boolean);
}

/** 会话里的名字常是简称（「琳」），总结里是全名（「王琳」）：单字名只匹配以它结尾的两三字中文名。 */
function samePerson(name: string, other: string): boolean {
  if (name === other) return true;
  if (name.length === 1) return /^[\p{Script=Han}]{2,3}$/u.test(other) && other.endsWith(name);
  if (other.length === 1) return /^[\p{Script=Han}]{2,3}$/u.test(name) && name.endsWith(other);
  return name.length >= 2 && other.length >= 2 && (other.includes(name) || name.includes(other));
}

/** 英文词（≥3 个字母）和中文二字词，用来粗略比较两段话是否在说同一件事。 */
export function keywordTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const word of text.toLowerCase().match(/[a-z][a-z0-9.+-]{2,}/g) ?? []) if (!STOP_WORDS.has(word)) tokens.add(word);
  for (const run of text.match(/[\p{Script=Han}]+/gu) ?? []) {
    for (let index = 0; index + 1 < run.length; index++) tokens.add(run.slice(index, index + 2));
  }
  return tokens;
}

export function relatedOwnSessions(
  db: RunnerDatabase,
  input: { names: string[]; projectId?: string; texts: string[]; now: Date; limit?: number }
): OwnSessionSummary[] {
  const since = new Date(input.now.getTime() - OWN_SESSION_CONTEXT_HOURS * 3_600_000).toISOString();
  const names = [...new Set(input.names.flatMap(nameVariants))];
  const words = keywordTokens(input.texts.join("\n"));
  return listOwnSessionSummaries(db, { since, limit: 200 })
    .map(row => ({ row, score: score(row, names, input.projectId ?? "", words) }))
    .filter(item => item.score >= 2)
    .sort((a, b) => b.score - a.score || b.row.last_turn_at.localeCompare(a.row.last_turn_at))
    .slice(0, input.limit ?? OWN_SESSION_CONTEXT_LIMIT)
    .map(item => item.row);
}

function score(row: OwnSessionSummary, names: string[], projectId: string, words: Set<string>): number {
  const text = `${row.headline}\n${row.summary}`;
  const people = row.people.flatMap(nameVariants);
  const person = names.some(name => people.some(other => samePerson(name, other)) || (name.length >= 2 && text.includes(name)));
  const project = Boolean(projectId) && row.project_id === projectId;
  let shared = 0;
  for (const token of keywordTokens(text)) if (words.has(token)) shared++;
  // 同项目单靠项目名只给 1.5 分，必须同时有关键词重合（>=2）或提到同人，避免同项目无关聊天被误贴成 own_session_link；
  // 同人匹配也要求有至少 1 个关键词重合或同项目，避免普通寒暄/分工讨论误关联旧编码会话。
  const personScore = person ? (shared >= 1 || project ? 3 : 1.5) : 0;
  const projectScore = project ? 1.5 : 0;
  const keywordScore = shared >= 2 ? Math.min(shared, 12) * 0.25 : 0;
  return personScore + projectScore + keywordScore;
}

export function ownSessionLines(rows: OwnSessionSummary[], timeZone: string, neutralize: (text: string) => string): { lines: string[]; refs: OwnSessionContextRef[] } {
  const refs = rows.map((row, index) => ({ ref: `s${index + 1}`, session_key: row.session_key }));
  const lines = rows.map((row, index) => {
    const at = new Date(row.last_turn_at).toLocaleString("zh-CN", {
      timeZone, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false
    });
    const where = row.project_id || row.cwd.split(/[\\/]/).filter(Boolean).at(-1) || row.agent;
    const people = row.people.length ? `；提到：${row.people.join("、")}` : "";
    const summary = row.summary.replace(/\s+/g, " ").slice(0, 150);
    return bt("b.pi.ownSessions.ownSessionRelevance.4", { value: index + 1, at, agent: row.agent, neutralize: neutralize(where), neutralize2: neutralize(row.headline), value2: STATUS_TEXT()[row.status], neutralize3: neutralize(summary), neutralize4: neutralize(people) });
  });
  return { lines, refs };
}
