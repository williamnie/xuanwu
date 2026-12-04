/**
 * 圈子 · 人的"最近在聊"（docs/design/personal-agent-experience.md 10.5）：Pi 给最近 7 天常联系的人
 * 写几条最近在聊的事，每条带出处会话和日期，页面点开能看原话。
 *
 * 每轮最多写 5 个人；一个人有新消息、且上次写超过一天才重写。只用用户和这个人之间、或这个人在群里说的话。
 * 模型失败不记结果，下一轮再试。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { cleanString } from "../../util/values.ts";
import type { TriageModel } from "../inbox/triageRunner.ts";
import { modelJson } from "../onboarding/onboardingErrors.ts";

export type PersonTopic = { date: string; text: string; chat_id: number; chat_label: string };

const WINDOW_DAYS = 7;
const PEOPLE_PER_RUN = 5;
const MESSAGES_MAX = 60;
const REWRITE_MS = 86_400_000;

export const TOPICS_SYSTEM_PROMPT = `你是用户的个人助理 Pi。下面是用户和一位同事最近一周的消息（每行带日期和会话编号）。
用三到四条短句概括他们最近在聊什么事，按时间从新到旧；只写事情，不评价人。每条注明出处会话编号和日期。
只输出一个 JSON 对象：{"topics":[{"date":"11-06","text":"一句话","chat_id":12}]}。chat_id 只能用消息里出现过的编号。不要输出 JSON 以外的文字。`;

type Line = { id: number; chat_id: number; label: string; actor: string; is_self: number; occurred_at: string; content: string };

/** 跑一轮：返回这一轮写了几个人。 */
export async function refreshPersonTopics(db: RunnerDatabase, model: TriageModel, now = new Date(), signal?: AbortSignal): Promise<number> {
  const since = new Date(now.getTime() - WINDOW_DAYS * 86_400_000).toISOString();
  const people = db.sqlite.query<{ source: string; sender_key: string; n: number; last_id: number; generated_at: string | null; last_event_id: number | null }, [string]>(`
    select e.source, e.sender_key, count(*) as n, max(e.id) as last_id, t.generated_at, t.last_event_id
    from external_events e
    join inbox_chats ec on ec.id=e.inbox_chat_id and (ec.chat_type='direct' or e.inbox_status<>'context')
    left join inbox_person_topics t on t.source=e.source and t.person_key=e.sender_key
    where e.is_self=0 and e.inbox_chat_id>0 and e.sender_key<>'' and e.occurred_at>?
      and e.inbox_chat_id in (select id from inbox_chats where tier_override<>'excluded')
    group by e.source, e.sender_key order by n desc limit 30`).all(since);
  let written = 0;
  for (const person of people) {
    if (written >= PEOPLE_PER_RUN || signal?.aborted) break;
    const fresh = person.generated_at && now.getTime() - Date.parse(person.generated_at) < REWRITE_MS;
    if (fresh || (person.last_event_id ?? 0) >= person.last_id) continue;
    const lines = personLines(db, person.source, person.sender_key, since);
    if (lines.length < 2) continue;
    try {
      const response = await model({
        systemPrompt: TOPICS_SYSTEM_PROMPT, userPrompt: topicsPrompt(lines), schema: {}, schemaId: "circle.person_topics.v1",
        attempt: 1, signal: signal ?? new AbortController().signal
      });
      const topics = parseTopics(response.output, lines);
      db.sqlite.run(`insert into inbox_person_topics (source, person_key, items_json, last_event_id, generated_at) values (?, ?, ?, ?, ?)
        on conflict(source, person_key) do update set items_json=excluded.items_json, last_event_id=excluded.last_event_id, generated_at=excluded.generated_at`,
      [person.source, person.sender_key, JSON.stringify(topics), person.last_id, now.toISOString()]);
      written++;
    } catch {
      // 模型失败：下一轮再试
    }
  }
  return written;
}

/** 这个人说的话 + 你在和他的单聊里说的话。 */
function personLines(db: RunnerDatabase, source: string, key: string, since: string): Line[] {
  return db.sqlite.query<Line, [string, string, string, string, string]>(`
    select e.id, e.inbox_chat_id as chat_id, c.label, e.actor, e.is_self, e.occurred_at, e.content
    from external_events e join inbox_chats c on c.id=e.inbox_chat_id
    where e.source=? and e.occurred_at>? and (
      e.sender_key=? or (e.is_self=1 and c.chat_type='direct' and c.id in (
        select inbox_chat_id from external_events where source=? and sender_key=? and inbox_chat_id>0)))
    order by e.occurred_at desc limit ${MESSAGES_MAX}`).all(source, since, key, source, key).reverse();
}

export function topicsPrompt(lines: Line[]): string {
  return lines.map((line) => `[${line.occurred_at.slice(5, 10)} 会话${line.chat_id}${line.label ? `·${line.label}` : ""}] ${line.is_self ? "用户" : line.actor || "对方"}：${cleanString(line.content).replace(/\s+/g, " ").slice(0, 200)}`).join("\n");
}

export function parseTopics(raw: unknown, lines: Pick<Line, "chat_id" | "label">[]): PersonTopic[] {
  const value = modelJson(raw);
  const labels = new Map(lines.map((line) => [line.chat_id, line.label]));
  const topics = Array.isArray(value.topics) ? value.topics : [];
  return topics.flatMap((item) => {
    const topic = item && typeof item === "object" ? item as Record<string, unknown> : {};
    const chatId = Number(topic.chat_id);
    const text = cleanString(topic.text).slice(0, 120);
    if (!text || !labels.has(chatId)) return [];
    return [{ date: cleanString(topic.date).slice(0, 5), text, chat_id: chatId, chat_label: labels.get(chatId) ?? "" }];
  }).slice(0, 4);
}

export function readPersonTopics(db: RunnerDatabase, source: string, key: string): { topics: PersonTopic[]; generated_at: string } {
  const row = db.sqlite.query<{ items_json: string; generated_at: string }, [string, string]>(
    "select items_json, generated_at from inbox_person_topics where source=? and person_key=?"
  ).get(source, key);
  try {
    return { topics: row ? JSON.parse(row.items_json) as PersonTopic[] : [], generated_at: row?.generated_at ?? "" };
  } catch {
    return { topics: [], generated_at: row?.generated_at ?? "" };
  }
}
