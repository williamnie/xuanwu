import type { RunnerDatabase } from "../db/database.ts";
import { formatModelVisibleToolOutput } from "../security/promptInjectionDefense.ts";
import type { AppCard } from "./appContract.ts";
import { bt } from "../i18n/text.ts";

/** 之前引用过的卡片最多带几张进上下文，以及往回看多少句用户发言。 */
const RECENT_REF_LIMIT = 2;
const RECENT_USER_MESSAGES = 20;

export type AppMessageCardRef = { card_id: string; title: string };

/** 卡片的模型可见快照：只放事实与可用动作，按不可信内容包裹。 */
export function appCardContext(card: AppCard): string {
  const { id, label, headline, body, facts, evidence, source, choices, primary, secondary } = card;
  return formatModelVisibleToolOutput({
    id, label, headline, body, source, evidence, facts,
    ...(choices?.length ? { choices: choices.map((c) => ({ id: c.id, label: c.label })) } : {}),
    ...(primary ? { primary } : {}),
    ...(secondary.length ? { secondary } : {})
  });
}

export function appCardTitle(card: AppCard): string {
  return card.facts?.find(fact => fact.key === "short_title" || fact.label === "短标题")?.value || card.headline;
}

export function saveAppMessageCardRef(db: RunnerDatabase, messageId: string, card: AppCard, context: string, at: string): void {
  db.sqlite.run("insert or replace into app_message_card_refs values(?,?,?,?,?)", [messageId, card.id, appCardTitle(card), context, at]);
}

/**
 * 最近几句用户发言里引用过的卡片（不含本句引用的这张）。玄武的会话历史只有原话，
 * 去掉引用后再追问「刚才那条」时靠这里补上当时问的是哪张卡。
 */
export function recentAppCardRefsContext(db: RunnerDatabase, excludeCardId?: string): string {
  const rows = db.sqlite.query<{ card_id: string; text: string; context: string }, [number]>(`
    select r.card_id, m.text, r.context from (
      select id, text, created_at from app_messages where role='user' order by created_at desc limit ?
    ) m join app_message_card_refs r on r.message_id=m.id order by m.created_at desc`).all(RECENT_USER_MESSAGES);
  const seen = new Set(excludeCardId ? [excludeCardId] : []);
  const picked: string[] = [];
  for (const row of rows) {
    if (seen.has(row.card_id)) continue;
    seen.add(row.card_id);
    picked.push(bt("b.app.appMessageCardRefs.1", { value: row.text.slice(0, 200), context: row.context }));
    if (picked.length >= RECENT_REF_LIMIT) break;
  }
  if (!picked.length) return "";
  return bt("b.app.appMessageCardRefs.2") + picked.join("\n");
}

export function listAppMessageCardRefs(db: RunnerDatabase, messageIds: string[]): Map<string, AppMessageCardRef> {
  const refs = new Map<string, AppMessageCardRef>();
  if (!messageIds.length) return refs;
  const rows = db.sqlite.query<{ message_id: string; card_id: string; title: string }, string[]>(
    `select message_id, card_id, title from app_message_card_refs where message_id in (${messageIds.map(() => "?").join(",")})`
  ).all(...messageIds);
  for (const row of rows) refs.set(row.message_id, { card_id: row.card_id, title: row.title });
  return refs;
}
