/** matter_list：主人在对话里说的是哪件事。正在办的总是列出来；按词、按字挨着找，找不到也不只回一个空列表。 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getMatter, listMatters, type Matter } from "./matterStore.ts";
import { activeMatterWork } from "./matterWork.ts";

const LIMIT = 20;
/** 查询里的字词（两个字一组）至少有这么多在事项里出现，才算说的可能是它。 */
const MATCH_SHARE = 0.3;

export function listOwnerMatters(db: RunnerDatabase, query: string) {
  const work = activeMatterWork(db);
  const doing = new Map(work.map((item) => [item.matter_id, item]));
  const rest = listMatters(db, { limit: 200 }).filter((matter) => !doing.has(matter.id));
  const wanted = pairs(query);
  const scored = rest.map((matter) => ({ matter, share: wanted.length === 0 ? 1 : shareOf(wanted, searchText(db, matter)) }));
  const matched = scored.filter((item) => item.share >= MATCH_SHARE).sort((a, b) => b.share - a.share).map((item) => item.matter);
  const active = work.flatMap((item) => getMatter(db, item.matter_id) ?? []);
  const nothingMatched = wanted.length > 0 && matched.length === 0 && rest.length > 0;
  const shown = [...active, ...(nothingMatched ? rest : matched)].slice(0, LIMIT);
  return {
    matters: shown.map((matter) => {
      const now = doing.get(matter.id);
      return {
        id: matter.id, status: matter.status, title: matter.title, project_id: matter.project_id,
        words: lastQuote(db, matter.id).slice(0, 200), updated_at: matter.updated_at,
        ...(now ? { working_on_it_now: { state: now.state, ...(now.step ? { step: now.step.slice(0, 200) } : {}), ...(now.approvals.length ? { approvals_waiting: now.approvals.length } : {}) } } : {})
      };
    }),
    ...(nothingMatched ? { note: "nothing matched the query, so these are the active and most recent unfinished matters; check them before saying it does not exist" } : {})
  };
}

function lastQuote(db: RunnerDatabase, matterId: number): string {
  return db.sqlite.query<{ raw_quote: string }, [number]>("select raw_quote from matter_intents where matter_id = ? order by id desc limit 1").get(matterId)?.raw_quote ?? "";
}

function searchText(db: RunnerDatabase, matter: Matter): string {
  const quotes = db.sqlite.query<{ text: string }, [number]>("select raw_quote as text from matter_intents where matter_id = ?").all(matter.id);
  const people = db.sqlite.query<{ text: string }, [number]>(`
    select distinct x.actor as text from matter_links l join external_events x on l.entity_type = 'external_event' and l.entity_id = cast(x.id as text) where l.matter_id = ?
  `).all(matter.id);
  return normalize([matter.title, matter.waiting_topic, ...quotes.map((row) => row.text), ...people.map((row) => row.text)].join("\n"));
}

const normalize = (text: string) => text.toLowerCase();

/** 每个词拆成相邻两个字一组；中文没有空格，整句也能找。 */
function pairs(query: string): string[] {
  const words = normalize(query).match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(words.flatMap((word) => {
    const chars = Array.from(word);
    return chars.length <= 2 ? [word] : chars.slice(1).map((char, index) => chars[index]! + char);
  }))];
}

const shareOf = (wanted: string[], text: string) => wanted.filter((pair) => text.includes(pair)).length / wanted.length;
