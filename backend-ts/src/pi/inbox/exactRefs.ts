/**
 * 编号照原样：模型转述时会把编号改写（sess_… 写成 session_…），改过的编号谁也查不到。
 * 这里按聊天里的原文改回来，并从聊天里出现过的链接认出一类编号在哪个网站上（不写死任何一家）。
 * 叶子模块：只读 external_events。
 */
import type { RunnerDatabase } from "../../db/database.ts";

const BODY = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?=[a-z0-9]*[0-9])[a-z0-9]{20,}";
const PREFIX = "[a-z]{2,20}[_-]";
const PREFIXED_ID = new RegExp(`(?<![a-z0-9_-])(${PREFIX})(${BODY})(?![a-z0-9_-])`, "gi");
const URL_TEXT = /https?:\/\/[^\s<>"'`，。；）)】\]]+/gi;
const SCAN_LIMIT = 100;

/** 把文字里改写过的编号换回聊天里的写法。只在聊天里恰好有一种写法、而且和现在的不同时才换。 */
export function restoreExactRefs(db: RunnerDatabase, text: string): string {
  return text.replace(PREFIXED_ID, (token: string, _prefix: string, body: string) => {
    const seen = spellings(db, body);
    return seen.length === 1 ? seen[0]! : token;
  });
}

/** 同上，对象里的每一段文字都处理；没有编号时原样返回。 */
export function restoreExactRefsDeep<T>(db: RunnerDatabase, value: T): T {
  if (typeof value === "string") return restoreExactRefs(db, value) as T;
  if (Array.isArray(value)) return value.map((item) => restoreExactRefsDeep(db, item)) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, restoreExactRefsDeep(db, item)])) as T;
  }
  return value;
}

/** 文字里的链接和带前缀的编号，按出现顺序去重。链接里带的编号算在链接里，不再单列。 */
export function findRefs(text: string): string[] {
  const urls = [...text.matchAll(URL_TEXT)].map((match) => match[0].replace(/[.,;:!?]+$/, ""));
  const ids = [...text.replace(URL_TEXT, " ").matchAll(PREFIXED_ID)].map((match) => match[0]);
  return [...new Set([...urls, ...ids])];
}

/** 编号去掉前缀的部分：前缀被改写时也能认出是同一个。链接原样返回。 */
export function refBody(ref: string): string {
  const match = new RegExp(`^${PREFIX}(${BODY})$`, "i").exec(ref);
  return match?.[1] ?? ref;
}

/** 这个编号（或链接）在哪个网站上：链接看自己，编号看聊天里带同类编号的链接最多指向哪里。认不出时为空。 */
export function refHome(db: RunnerDatabase, ref: string): string {
  if (/^https?:\/\//i.test(ref)) return hostOf(ref);
  const prefix = new RegExp(`^(${PREFIX})(?:${BODY})$`, "i").exec(ref)?.[1];
  if (!prefix) return "";
  const same = new RegExp(`[=/]${prefix}(?:${BODY})`, "i");
  const counts = new Map<string, number>();
  for (const content of contentsWith(db, ["://", prefix])) {
    for (const [url] of content.matchAll(URL_TEXT)) {
      const host = same.test(url) ? hostOf(url) : "";
      if (host) counts.set(host, (counts.get(host) ?? 0) + 1);
    }
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

/** 聊天里这个编号的写法。带前缀的写法优先；只出现过不带前缀的，说明前缀是模型加的。 */
function spellings(db: RunnerDatabase, body: string): string[] {
  const pattern = new RegExp(`(?<![a-z0-9_-])(${PREFIX})?${body}(?![a-z0-9_-])`, "gi");
  const found = contentsWith(db, [body]).flatMap((content) => [...content.matchAll(pattern)]);
  const prefixed = [...new Set(found.filter((match) => match[1]).map((match) => match[0]))];
  return prefixed.length > 0 ? prefixed : [...new Set(found.map((match) => match[0]))];
}

/** 玄武代发的消息可能带着改错的编号，不能当原文。 */
function contentsWith(db: RunnerDatabase, parts: string[]): string[] {
  return db.sqlite.query<{ content: string }, string[]>(
    `select content from external_events where origin<>'xuanwu_sent' and ${parts.map(() => "instr(lower(content), lower(?)) > 0").join(" and ")}
     order by id desc limit ${SCAN_LIMIT}`
  ).all(...parts).map((row) => row.content);
}

function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return ""; }
}
