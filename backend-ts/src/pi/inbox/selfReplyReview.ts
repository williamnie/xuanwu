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
import { recordHandledElsewhere } from "../feedback/behaviorFeedback.ts";
import type { TriageModel } from "./triageRunner.ts";
import { bt } from "../../i18n/text.ts";

export const SELF_REPLY_REVIEW_KEY = "pi.self_reply_review";
export const SELF_REPLY_SETTLE_MS = 60_000;
export const SELF_REPLY_REVIEW_ACTOR = "inbox_self_reply";
const MESSAGES_MAX = 12;
const RECENT_SCAN_LIMIT = 30;
const CHATS_PER_RUN = 5;

export const REVIEW_SYSTEM_PROMPT = `你是用户的个人助理 Pi。下面是一段会话里还开着的事（待办、还没开始的工程活），以及这些事建好之后会话里的后续对话。
判断哪些事用户本人的回复已经说明办完了、或者明确不用做了。只在很确定时才算：
- "部署好了""已经发了""搞定"这类明确说做完的算；
- "不是 bug""按设计就是这样""不用改了""取消吧"这类明确说明不用做或不是问题的算；
- "好的""收到""我晚点弄""在看了"只是答应，不算；
- 说的是别的事，不算。
只输出一个 JSON 对象：{"done":["todo:12"],"why":"一句话理由"}。done 里只能放列表里的 ref；都不算时 done 为空数组。不要输出 JSON 以外的文字。`;

type Cursor = Record<string, string>;
export type ReviewMessage = { isSelf: boolean; actor?: string; content: string };

type RecentEventRow = { id: number; occurred_at: string; received_at: string; is_self: number; actor: string; content: string };
type ResolvedEvent = { id: number; effectiveMs: number; isSelf: boolean; actor: string; content: string };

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

function isAfterIso(next: string, prev: string | undefined): boolean {
  if (!prev) return true;
  const nextMs = Date.parse(next);
  const prevMs = Date.parse(prev);
  if (Number.isFinite(nextMs) && Number.isFinite(prevMs)) return nextMs > prevMs;
  return next > prev;
}

/** 与 inboxIngest.clampTime 对齐：插件时间超前于本机时取 received_at，回放/历史取 occurred_at。 */
function effectiveEventMs(occurredAt: string, receivedAt: string): number {
  const occurred = Date.parse(occurredAt);
  const received = Date.parse(receivedAt);
  if (Number.isFinite(occurred) && Number.isFinite(received)) return Math.min(occurred, received);
  return Number.isFinite(occurred) ? occurred : received;
}

function extractMaxEventRef(text: string): number {
  let maxId = 0;
  for (const match of text.matchAll(/external_event:(\d+)/g)) {
    const id = Number(match[1]);
    if (Number.isSafeInteger(id) && id > maxId) maxId = id;
  }
  return maxId;
}

/** 反查该待办 / Issue 对应的分拣 run 截断点（last_event_id），避免漏掉分拣耗时期间发出的本人回复。 */
function itemTriageCutoffEventId(db: RunnerDatabase, chatId: number, item: OpenItem): number | null {
  const sourceText = item.kind === "issue"
    ? db.sqlite.query<{ description: string }, [number]>("select description from issues where id=?").get(item.id)?.description ?? ""
    : db.sqlite.query<{ evidence_refs_json: string }, [number]>("select evidence_refs_json from attention_inbox_items where id=?").get(item.id)?.evidence_refs_json ?? "";
  const refEventId = extractMaxEventRef(sourceText);
  if (refEventId <= 0) return null;
  const run = db.sqlite.query<{ last_event_id: number }, [number, number, number]>(
    "select last_event_id from inbox_triage_runs where inbox_chat_id=? and first_event_id<=? and last_event_id>=? order by id desc limit 1"
  ).get(chatId, refEventId, refEventId);
  return run && run.last_event_id > 0 ? run.last_event_id : null;
}

function loadRecentEvents(db: RunnerDatabase, chatId: number, lastSelfMs: number): ResolvedEvent[] {
  return db.sqlite.query<RecentEventRow, [number]>(
    `select id, occurred_at, received_at, is_self, actor, content from external_events where inbox_chat_id=? order by id desc limit ${RECENT_SCAN_LIMIT}`
  ).all(chatId)
    .map((row) => ({
      id: row.id,
      effectiveMs: effectiveEventMs(row.occurred_at, row.received_at),
      isSelf: row.is_self === 1,
      actor: cleanString(row.actor),
      content: cleanString(row.content)
    }))
    .filter((row) => row.content !== "" && Number.isFinite(row.effectiveMs) && row.effectiveMs <= lastSelfMs)
    .reverse();
}

export function reviewUserPrompt(items: OpenItem[], messages: Array<ReviewMessage | string>): string {
  const lines = messages.map((msg) => {
    if (typeof msg === "string") return `- [本人] ${msg}`;
    const role = msg.isSelf ? "本人" : (msg.actor || "对方");
    return `- [${role}] ${msg.content}`;
  });
  return ["还开着的事：", ...items.map((item) => `- ${item.ref}：${item.title}`), "", "之后的对话：", ...lines].join("\n");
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
  // 正在分拣中的会话先跳过、不推进游标，避免新待办 / Issue 落库前就把本次本人回复跳过。
  const chats = db.sqlite.query<{ id: number; last_self_at: string }, [string]>(
    "select id, last_self_at from inbox_chats where last_self_at<>'' and state<>'triaging' and julianday(last_self_at) <= julianday(?) order by last_self_at desc limit 200"
  ).all(settled).filter((chat) => isAfterIso(chat.last_self_at, cursor[String(chat.id)])).slice(0, CHATS_PER_RUN);
  let closed = 0;
  for (const chat of chats) {
    const lastSelfMs = Date.parse(chat.last_self_at);
    const openItems = openChatItems(db, chat.id);
    const recent = openItems.length && Number.isFinite(lastSelfMs) ? loadRecentEvents(db, chat.id, lastSelfMs) : [];
    const matched = openItems.map((item) => ({
      item,
      cutoffEventId: itemTriageCutoffEventId(db, chat.id, item),
      createdMs: Date.parse(item.created_at)
    })).filter(({ cutoffEventId, createdMs }) => {
      if (cutoffEventId !== null) return recent.some((ev) => ev.isSelf && ev.id > cutoffEventId);
      return Number.isFinite(createdMs) && createdMs < lastSelfMs && recent.some((ev) => ev.isSelf && ev.effectiveMs > createdMs);
    });
    const items = matched.map((entry) => entry.item);
    const messages = matched.length ? recent.filter((ev) => matched.some(({ cutoffEventId, createdMs }) =>
      cutoffEventId !== null ? ev.id > cutoffEventId : ev.effectiveMs > createdMs
    )).slice(-MESSAGES_MAX) : [];
    const selfReplies = messages.filter((ev) => ev.isSelf);
    if (items.length && selfReplies.length) {
      try {
        const response = await model({
          systemPrompt: REVIEW_SYSTEM_PROMPT, userPrompt: reviewUserPrompt(items, messages), schema: {}, schemaId: "inbox.self_reply_review.v1",
          attempt: 1, signal: signal ?? new AbortController().signal
        });
        const parsed = parseReviewOutput(response.output, items);
        const record = parsed.done.length
          ? closeChatItems(db, chat.id, parsed.done, { actor: SELF_REPLY_REVIEW_ACTOR, why: parsed.why || bt("b.pi.inbox.selfReplyReview.1", { value: selfReplies.at(-1)!.content.slice(0, 40) }), by: "reply", now })
          : null;
        if (record) {
          for (const closedItem of record.items) {
            recordHandledElsewhere(db, {
              signalKind: "self_reply_closed",
              subjectRef: closedItem.ref,
              inboxChatId: chat.id,
              actor: SELF_REPLY_REVIEW_ACTOR,
              itemCreatedAt: closedItem.created_at,
              actedAt: chat.last_self_at,
              summary: closedItem.title,
              detail: { why: record.why, undo_id: record.undo_id },
              now
            });
          }
        }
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
