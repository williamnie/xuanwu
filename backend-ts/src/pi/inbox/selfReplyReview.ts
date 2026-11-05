/**
 * 你在会话里回过之后，看看那件事是不是已经办完（docs/design/personal-agent-experience.md 5.1）。
 *
 * 本人消息不进分拣（只当上下文），所以单独看：会话里最近一条本人消息过了一分钟（你可能连着发几条），
 * 而这个会话里还有开着的待办或还没开始的工程活，就把你在这些事建好之后说的话和这几件事交给模型，
 * 让它挑出"你的回复已经说明办完了 / 不用做了"的那几件；拿不准的不关。关闭可在"我替你处理了"里撤销。
 * 每个会话记一个游标（已经看过的本人消息时间），同一条回复只看一次。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { cleanString } from "../../util/values.ts";
import { modelJson } from "../onboarding/onboardingErrors.ts";
import { closeChatItems, openChatItems, type OpenItem } from "./replyClose.ts";
import type { TriageModel } from "./triageRunner.ts";

export const SELF_REPLY_REVIEW_KEY = "pi.self_reply_review";
export const SELF_REPLY_SETTLE_MS = 60_000;
export const SELF_REPLY_REVIEW_ACTOR = "inbox_self_reply";
const REPLIES_MAX = 6;
const CHATS_PER_RUN = 5;

export const REVIEW_SYSTEM_PROMPT = `你是用户的个人助理 Pi。下面是一段会话里还开着的事（待办、还没开始的工程活），以及用户本人在这些事建好之后在会话里说的话。
判断哪些事用户的话已经说明办完了、或者明确不用做了。只在很确定时才算：
- "部署好了""已经发了""搞定"这类明确说做完的算；
- "好的""收到""我晚点弄""在看了"只是答应，不算；
- 说的是别的事，不算。
只输出一个 JSON 对象：{"done":["todo:12"],"why":"一句话理由"}。done 里只能放列表里的 ref；都不算时 done 为空数组。不要输出 JSON 以外的文字。`;

type Cursor = Record<string, string>;

function readCursor(db: RunnerDatabase): Cursor {
  try {
    const parsed = JSON.parse(db.sqlite.query<{ value: string }, [string]>("select value from app_preferences where key=?").get(SELF_REPLY_REVIEW_KEY)?.value || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Cursor : {};
  } catch { return {}; }
}

function writeCursor(db: RunnerDatabase, cursor: Cursor, now: Date): void {
  db.sqlite.run("insert into app_preferences (key, value, updated_at) values (?, ?, ?) on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at",
    [SELF_REPLY_REVIEW_KEY, JSON.stringify(cursor), now.toISOString()]);
}

export function reviewUserPrompt(items: OpenItem[], replies: string[]): string {
  return ["还开着的事：", ...items.map((item) => `- ${item.ref}：${item.title}`), "", "用户之后说的话：", ...replies.map((text) => `- ${text}`)].join("\n");
}

export function parseReviewOutput(raw: unknown, items: OpenItem[]): { done: string[]; why: string } {
  const value = modelJson(raw);
  const allowed = new Set(items.map((item) => item.ref));
  const done = Array.isArray(value.done) ? [...new Set(value.done.map((ref) => cleanString(ref)).filter((ref) => allowed.has(ref)))] : [];
  return { done, why: cleanString(value.why).slice(0, 200) };
}

/** 跑一轮：返回这一轮关掉的件数。模型失败的会话不推进游标，下一轮再试。 */
export async function reviewSelfReplies(db: RunnerDatabase, model: TriageModel, now = new Date(), signal?: AbortSignal): Promise<number> {
  const cursor = readCursor(db);
  const settled = new Date(now.getTime() - SELF_REPLY_SETTLE_MS).toISOString();
  const chats = db.sqlite.query<{ id: number; last_self_at: string }, [string]>(
    "select id, last_self_at from inbox_chats where last_self_at<>'' and julianday(last_self_at) <= julianday(?) order by last_self_at desc limit 200"
  ).all(settled).filter((chat) => (cursor[String(chat.id)] ?? "") < chat.last_self_at).slice(0, CHATS_PER_RUN);
  let closed = 0;
  for (const chat of chats) {
    const items = openChatItems(db, chat.id).filter((item) => item.created_at < chat.last_self_at);
    const since = items.reduce((min, item) => (item.created_at < min ? item.created_at : min), chat.last_self_at);
    const replies = items.length ? db.sqlite.query<{ content: string }, [number, string, string]>(
      `select content from external_events where inbox_chat_id=? and is_self=1 and occurred_at>? and occurred_at<=? order by occurred_at desc limit ${REPLIES_MAX}`
    ).all(chat.id, since, chat.last_self_at).map((row) => cleanString(row.content)).filter(Boolean).reverse() : [];
    if (items.length && replies.length) {
      try {
        const response = await model({
          systemPrompt: REVIEW_SYSTEM_PROMPT, userPrompt: reviewUserPrompt(items, replies), schema: {}, schemaId: "inbox.self_reply_review.v1",
          attempt: 1, signal: signal ?? new AbortController().signal
        });
        const parsed = parseReviewOutput(response.output, items);
        const record = parsed.done.length
          ? closeChatItems(db, chat.id, parsed.done, { actor: SELF_REPLY_REVIEW_ACTOR, why: parsed.why || `你说"${replies.at(-1)!.slice(0, 40)}"`, by: "reply", now })
          : null;
        closed += record?.items.length ?? 0;
      } catch {
        continue; // 模型失败：游标不动，下一轮再看
      }
    }
    cursor[String(chat.id)] = chat.last_self_at;
  }
  if (chats.length) writeCursor(db, cursor, now);
  return closed;
}
