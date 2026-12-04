/**
 * ADR-XW-0103 §6.2：用户开始做了、停在一半超过一天的事，进早报一次。这里只筛候选，是否真没做完由 stalledCheck.ts 核对。
 * 「还差什么」由会话总结给出；后来在别的会话接着做了、或有了新动静的不提。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { listOwnSessionSummaries, type OwnSessionSummary } from "../ownSessions/ownSessionStore.ts";
import { keywordTokens } from "../ownSessions/ownSessionRelevance.ts";
import { listOpenMatters, ownWorkOn } from "./openMatters.ts";

const DAY_MS = 86_400_000;
export const STALLED_AFTER_MS = DAY_MS;
const STALLED_WITHIN_DAYS = 7;
export const STALLED_LIMIT = 3;
const CANDIDATE_LIMIT = 10;
const SHARED_BRANCHES = /^(?:main|master|dev|develop|app-dev|app-prod|HEAD)?$/i;
/** 两个会话的标题重合到这个比例，当作同一件事换了个会话接着做。 */
const SAME_WORK_SHARE = 0.5;

/** who：在等这件事的人；没有就是用户自己的事。 */
export type StalledWork = { session_key: string; agent: string; project_id: string; title: string; remaining: string; who: string; at: string };

export const stalledKey = (item: Pick<StalledWork, "session_key" | "at">) => `${item.session_key}@${item.at}`;

/** confirmed：核对过确实没做完的；不给时返回待核对的候选。 */
export function stalledWork(db: RunnerDatabase, now: Date, confirmed?: ReadonlySet<string>): StalledWork[] {
  const sessions = listOwnSessionSummaries(db, { since: new Date(now.getTime() - STALLED_WITHIN_DAYS * DAY_MS).toISOString(), limit: 300 });
  const waiting = new Map<string, { title: string; who: string }>();
  for (const matter of listOpenMatters(db, now, STALLED_WITHIN_DAYS)) {
    const work = ownWorkOn(db, matter, now);
    if (work && !waiting.has(work.session_key)) waiting.set(work.session_key, { title: matter.title, who: matter.who });
  }
  const mentioned = mentionedBefore(db, now);
  return sessions.filter((row) => row.status === "in_progress" && now.getTime() - Date.parse(row.last_turn_at) >= STALLED_AFTER_MS
    && (row.remaining !== "" || waiting.has(row.session_key)) && !mentioned.has(`${row.session_key}@${row.last_turn_at}`)
    && !movedOn(db, row) && !sessions.some((other) => continuedIn(row, other)))
    .map((row) => ({
      session_key: row.session_key, agent: row.agent, project_id: row.project_id, title: waiting.get(row.session_key)?.title ?? row.headline,
      remaining: row.remaining, who: waiting.get(row.session_key)?.who ?? "", at: row.last_turn_at
    }))
    .sort((a, b) => Number(b.who !== "") - Number(a.who !== "") || b.at.localeCompare(a.at))
    .filter((item) => !confirmed || confirmed.has(stalledKey(item)))
    .slice(0, confirmed ? STALLED_LIMIT : CANDIDATE_LIMIT);
}

/** 总结之后会话又有了动静（还没来得及重新总结）。 */
function movedOn(db: RunnerDatabase, row: OwnSessionSummary): boolean {
  return Boolean(db.sqlite.query("select 1 from external_agent_sessions where id=? and (last_turn_at>? or last_prompt_at>?)").get(row.session_key, row.last_turn_at, row.last_turn_at));
}

function continuedIn(row: OwnSessionSummary, other: OwnSessionSummary): boolean {
  if (other.session_key === row.session_key || other.last_turn_at <= row.last_turn_at) return false;
  if (row.project_id !== other.project_id) return false;
  if (!SHARED_BRANCHES.test(row.branch) && row.branch === other.branch) return true;
  const words = keywordTokens(row.headline);
  const later = keywordTokens(`${other.headline}\n${other.summary}`);
  return words.size >= 4 && [...words].filter((word) => later.has(word)).length / words.size >= SAME_WORK_SHARE;
}

/** 早报里说过的不再说；会话有了新进展（时间变了）又停下，才再说一次。 */
function mentionedBefore(db: RunnerDatabase, now: Date): Set<string> {
  return new Set(db.sqlite.query<{ key: string }, [string]>(
    `select json_extract(s.value,'$.session_key')||'@'||json_extract(s.value,'$.at') as key
     from pi_briefs b, json_each(b.facts_json,'$.stalled') s
     where b.kind='morning' and b.delivery_status not in ('failed','target_changed','not_delivered','') and json_valid(b.facts_json) and julianday(b.created_at)>=julianday(?)`
  ).all(new Date(now.getTime() - (STALLED_WITHIN_DAYS + 1) * DAY_MS).toISOString()).map((row) => row.key));
}
