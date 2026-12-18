import type { RunnerDatabase } from "../../db/database.ts";
import { redactSensitiveText } from "../../util/redact.ts";

import { readUserTimeZone } from "../contact/userSchedule.ts";
import { quotedOriginal } from "./quotedMessages.ts";
import { localDateTime, neutralize } from "./triageContext.ts";
import { bt } from "../../i18n/text.ts";

const HEADING = () => (bt("b.pi.inbox.issueSourceText.1"));
const INTRO = () => (bt("b.pi.inbox.issueSourceText.2", { HEADING: HEADING() }));
const TRUNCATED = () => (bt("b.pi.inbox.issueSourceText.3"));
const TOTAL_LIMIT = 8000;
/** 原文段标题在各语言下的写法：建单时的界面语言可能和执行时不同，识别时两种都认。 */
export const ISSUE_SOURCE_HEADING_PATTERN = "(?:原文|Original messages)";
const PRIOR_SELF_WINDOW_MS = 30 * 60 * 1000;
const FOLLOW_SELF_WINDOW_MS = 5 * 60 * 1000;
const MAX_PRIOR_SELF_MESSAGES = 3;
const MAX_FOLLOW_SELF_MESSAGES = 2;
const MAX_WITHIN_SELF_MESSAGES = 20;
const AUTO_REPLY_PREFIX = /^\s*[\[【]自动回复[\]】]/;

type SourceMessage = { id: number; inbox_chat_id?: number; is_self?: number | boolean; actor: string; occurred_at: string; content: string };

/** 解析 evidence_refs 中的事件 ID，并补入同会话紧邻的本人上下文消息（发起提问与紧随回应），确保原文与附件完整。 */
export function issueSourceEventIds(db: RunnerDatabase, evidenceRefs: string[]): number[] {
  const baseIds = [...new Set(evidenceRefs
    .map(ref => /^external_event:(\d+)$/.exec(ref.trim())?.[1])
    .filter(Boolean).map(Number).filter(id => Number.isSafeInteger(id) && id > 0))];
  if (!baseIds.length) return [];

  const rows = db.sqlite.query<{ id: number; inbox_chat_id: number; occurred_at: string }, number[]>(
    `select id, inbox_chat_id, occurred_at from external_events
     where id in (${baseIds.map(() => "?").join(",")}) order by id asc`
  ).all(...baseIds);
  if (!rows.length) return baseIds;

  const allIds = new Set<number>(baseIds);
  const byChat = new Map<number, Array<{ id: number; occurred_at: string }>>();
  for (const row of rows) {
    if (row.inbox_chat_id <= 0) continue;
    const list = byChat.get(row.inbox_chat_id) ?? [];
    list.push({ id: row.id, occurred_at: row.occurred_at });
    byChat.set(row.inbox_chat_id, list);
  }

  for (const [chatId, chatRows] of byChat) {
    const minId = chatRows[0]!.id;
    const maxId = chatRows[chatRows.length - 1]!.id;
    const minMs = Date.parse(chatRows[0]!.occurred_at);
    const maxMs = Date.parse(chatRows[chatRows.length - 1]!.occurred_at);

    // 1. 向前找紧邻的本人发起消息（如“博哥，这几个提交可以上线么”+截图），允许中间夹自动回复或至多 1 条铺垫消息。
    const before = db.sqlite.query<{ id: number; is_self: number; occurred_at: string; content: string }, [number, number]>(
      `select id, is_self, occurred_at, content from external_events
       where inbox_chat_id = ? and id < ? order by id desc limit 6`
    ).all(chatId, minId);
    let nonSelfGap = 0;
    let pickedPrior = 0;
    for (const item of before) {
      const itemMs = Date.parse(item.occurred_at);
      if (Number.isFinite(minMs) && Number.isFinite(itemMs) && minMs - itemMs > PRIOR_SELF_WINDOW_MS) break;
      if (item.is_self === 1) {
        if (item.content.trim() !== "") {
          allIds.add(item.id);
          pickedPrior += 1;
          if (pickedPrior >= MAX_PRIOR_SELF_MESSAGES) break;
        }
        continue;
      }
      if (pickedPrior > 0) break;
      if (AUTO_REPLY_PREFIX.test(item.content)) continue;
      nonSelfGap += 1;
      if (nonSelfGap > 1) break;
    }

    // 2. 段内（证据之间）的本人消息全部带上；它们不占紧随回应的名额。
    const within = db.sqlite.query<{ id: number; content: string }, [number, number, number, number]>(
      `select id, content from external_events
       where inbox_chat_id = ? and id > ? and id < ? and is_self = 1 order by id asc limit ?`
    ).all(chatId, minId, maxId, MAX_WITHIN_SELF_MESSAGES);
    for (const item of within) if (item.content.trim() !== "") allIds.add(item.id);

    // 3. 紧随最后一条证据的本人回应（如“okk ,那我先看看”），限 5 分钟内、最多 2 条。
    const after = db.sqlite.query<{ id: number; occurred_at: string; content: string }, [number, number]>(
      `select id, occurred_at, content from external_events
       where inbox_chat_id = ? and id > ? and is_self = 1 order by id asc limit 6`
    ).all(chatId, maxId);
    let pickedFollow = 0;
    for (const item of after) {
      const itemMs = Date.parse(item.occurred_at);
      if (Number.isFinite(maxMs) && Number.isFinite(itemMs) && itemMs - maxMs > FOLLOW_SELF_WINDOW_MS) break;
      if (item.content.trim() === "") continue;
      allIds.add(item.id);
      pickedFollow += 1;
      if (pickedFollow >= MAX_FOLLOW_SELF_MESSAGES) break;
    }
  }

  return [...allIds].sort((a, b) => a - b);
}

/** 列出证据引用及同会话紧邻的本人上下文消息；配置了用户时区时将 UTC 转为本地时间，不改写正文。 */
export function issueSourceTextSection(db: RunnerDatabase, evidenceRefs: string[]): string {
  const ids = issueSourceEventIds(db, evidenceRefs);
  if (!ids.length) return "";
  const tz = readUserTimeZone(db);
  const rows = db.sqlite.query<SourceMessage, number[]>(
    `select id, is_self, actor, occurred_at, content from external_events
     where id in (${ids.map(() => "?").join(",")}) order by occurred_at asc, id asc`
  ).all(...ids).filter(row => row.content.trim() !== "");
  if (!rows.length) return "";
  let section = INTRO();
  for (const [index, row] of rows.entries()) {
    const original = quotedOriginal(db, row.id);
    const block = sourceBlock(row, tz) + (original ? bt("b.pi.inbox.issueSourceText.4") + sourceBlock(original, tz) : "");
    const remaining = rows.length - index - 1;
    const reserve = remaining ? omitted(remaining).length : 0;
    if (section.length + block.length + reserve > TOTAL_LIMIT) {
      return section + omitted(rows.length - index);
    }
    section += block;
  }
  return section;
}

export function formatSourceTimestamp(occurredAt: string, tz: { time_zone: string; source: "user" | "system" }): string {
  const trimmed = occurredAt.trim();
  if (tz.source === "user" && trimmed.endsWith("Z")) return neutralize(localDateTime(trimmed, tz.time_zone));
  return neutralize(trimmed.slice(0, 16).replace("T", " "));
}

function sourceBlock(row: SourceMessage, tz: { time_zone: string; source: "user" | "system" }): string {
  const chars = Array.from(neutralize(redactSensitiveText(row.content)));
  const content = chars.slice(0, 2000).join("") + (chars.length > 2000 ? TRUNCATED() : "");
  const actor = neutralize(row.actor);
  const label = row.is_self ? bt("b.pi.inbox.issueSourceText.6", { actor }) : actor;
  return `\n\n**${label}** · ${formatSourceTimestamp(row.occurred_at, tz)}\n`
    + content.split(/\r?\n/).map(line => `> ${line}`).join("\n");
}

function omitted(count: number): string {
  return bt("b.pi.inbox.issueSourceText.5", { count });
}

/** 提案重试或已有原文时保持原描述。附件仍由原有逻辑追加。 */
export function withIssueSourceText<T extends Record<string, unknown>>(db: RunnerDatabase, payload: T, evidenceRefs: string[]): T {
  const description = String(payload.description ?? "");
  if (new RegExp(`^## ${ISSUE_SOURCE_HEADING_PATTERN}\\s*$`, "m").test(description)) return payload;
  const section = issueSourceTextSection(db, evidenceRefs);
  return section ? { ...payload, description: `${description}\n\n${section}` } : payload;
}
