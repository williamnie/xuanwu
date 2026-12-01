/**
 * R3.3：给对话里的玄武看全局的 5 个只读工具（收件箱、会话、手机动态、账本、联系人）。
 *
 * - 工具创建时不访问数据库（注册表会用假的 db 列工具），数据库访问只在 execute 里。
 * - 分拣会话（含收件箱审议）拿不到这些工具：分拣只看准备好的上下文。
 * - 返回值经 formatModelVisibleToolOutput；消息正文、卡片正文等第三方内容再用 formatUntrustedContent 包一层。
 * - 找不到对象时返回一句话，不抛错；被用户排除的会话不返回任何内容。
 */
import { Type, type TSchema } from "typebox";
import type { AgentToolResult, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { RunnerDatabase } from "../../db/database.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { listInboxDecisions } from "../../db/repositories/inbox/inboxDecisions.ts";
import { listInboxChatMessages } from "../../db/repositories/inbox/inboxEvents.ts";
import { formatModelVisibleToolOutput, formatUntrustedContent } from "../../security/promptInjectionDefense.ts";
import { activeInboxChats } from "./inboxActiveChats.ts";
import { circlePeople } from "../circle/circleView.ts";
import { actionLabel, listPendingDecisions } from "../contact/pendingDecisions.ts";
import { isTriageSource } from "../contact/notifyUserTool.ts";
import { inboxDigest } from "../inbox/inboxDigest.ts";
import { effectiveTier } from "../inbox/effectiveInboxTier.ts";
import { listBrainEvents } from "./brainLedger.ts";
import { listTodos } from "../inbox/todos.ts";

import { knowLookup, knowLookupParameters, knowLookupResult } from "./knowLookup.ts";
import { PI_BRAIN_READ_TOOL_NAMES } from "./brainToolNames.ts";
import { bt } from "../../i18n/text.ts";

export { PI_BRAIN_READ_TOOL_NAMES };
export const BRAIN_TOOL_OUTPUT_MAX = 8000;
const TRUNCATED_NOTE = () => (bt("b.pi.brain.brainReadTools.1"));

type Context = { source?: string };

export function createPiBrainReadTools(db: RunnerDatabase, context: Context = {}): ToolDefinition[] {
  if (isTriageSource(context.source)) return [];
  return [
    tool("inbox_overview", "Inbox Overview",
      bt("b.pi.brain.brainReadTools.2"),
      Type.Object({}, { additionalProperties: false }), () => inboxOverview(db)),
    tool("inbox_chat_read", "Inbox Chat Read",
      bt("b.pi.brain.brainReadTools.3"),
      Type.Object({
        chat_id: Type.Integer({ minimum: 1 }),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 }))
      }, { additionalProperties: false }), (input) => inboxChatRead(db, input.chat_id, input.limit ?? 20)),
    tool("feed_read", "Feed Read",
      bt("b.pi.brain.brainReadTools.4"),
      Type.Object({
        card_id: Type.Optional(Type.String({ minLength: 1 })),
        kind: Type.Optional(Type.Union([Type.Literal("decide"), Type.Literal("running"), Type.Literal("delivered")]))
      }, { additionalProperties: false }), (input) => feedRead(db, input.card_id, input.kind)),
    tool("brain_events_list", "Brain Events List",
      bt("b.pi.brain.brainReadTools.5"),
      Type.Object({
        hours: Type.Optional(Type.Integer({ minimum: 1, maximum: 168 })),
        origin: Type.Optional(Type.String({ minLength: 1, maxLength: 40 })),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 }))
      }, { additionalProperties: false }), (input) => ({
        events: listBrainEvents(db, {
          sinceTime: new Date(Date.now() - (input.hours ?? 24) * 3600_000), origin: input.origin, limit: input.limit ?? 30
        }).map(({ id, origin, kind, subject_ref, project_id, title, importance, created_at }) =>
          ({ id, origin, kind, subject_ref, project_id, title, importance, created_at }))
      })),
    tool("know_lookup", "Know Lookup",
      bt("b.pi.brain.brainReadTools.6"),
      knowLookupParameters, (input) => knowLookup(db, input)),
    tool("person_lookup", "Person Lookup",
      bt("b.pi.brain.brainReadTools.7"),
      Type.Object({ query: Type.String({ minLength: 1, maxLength: 60 }) }, { additionalProperties: false }),
      (input) => personLookup(db, input.query)),
    tool("todo_list", "Todo List",
      bt("b.pi.brain.brainReadTools.8"),
      Type.Object({ days: Type.Optional(Type.Integer({ minimum: 1, maximum: 90 })) }, { additionalProperties: false }),
      (input) => {
        const list = listTodos(db, { days: input.days ?? 14 });
        const brief = (item: ReturnType<typeof listTodos>["open"][number]) => ({
          id: item.id, title: item.title, status: item.status, created_at: item.created_at, closed_at: item.closed_at ?? undefined,
          closed_by: item.closed_by || undefined, closed_why: item.closed_why || undefined, due_at: item.due_at || undefined,
          chat: item.chat?.label
        });
        return {
          open: { count: list.open.length, items: formatUntrustedContent(list.open.map(brief), "external_message") },
          closed: { days: list.closed_days, count: list.closed.length, items: formatUntrustedContent(list.closed.map(brief), "external_message") }
        };
      })
  ];
}

function tool<T extends TSchema>(
  name: typeof PI_BRAIN_READ_TOOL_NAMES[number], label: string, description: string, parameters: T,
  run: (input: Record<string, any>) => unknown
): ToolDefinition {
  return {
    name, label, description, parameters,
    async execute(_toolCallID, input) {
      let details: unknown;
      try { details = run((input ?? {}) as Record<string, any>); }
      catch (error) { details = { error: bt("b.pi.brain.brainReadTools.9", { value: error instanceof Error ? error.message : String(error) }) }; }
      return name === "know_lookup" ? knowLookupResult(details) : toolResult(details);
    }
  } as ToolDefinition;
}

function toolResult(details: unknown): AgentToolResult<unknown> {
  const serialized = JSON.stringify(details) ?? "";
  // 截断说明放在最前面，信封截掉尾部时它还在。
  const shown = serialized.length > BRAIN_TOOL_OUTPUT_MAX - 600 ? { note: TRUNCATED_NOTE(), ...(details as object) } : details;
  return { content: [{ type: "text", text: formatModelVisibleToolOutput(shown, { maxChars: BRAIN_TOOL_OUTPUT_MAX }) }], details };
}

function inboxOverview(db: RunnerDatabase) {
  const digest = inboxDigest(db);
  const pending = listPendingDecisions(db).map((item) => ({
    ref: item.ref, kind: item.action_types.map(actionLabel).join(bt("b.pi.brain.brainReadTools.10")), created_at: item.created_at,
    issue_id: item.issue_id || undefined, project_id: item.project_id || undefined, summary: item.summary
  }));
  const active = activeInboxChats(db, { from: digest.window_start, to: new Date().toISOString() });
  return {
    today: { since: digest.window_start, new_messages: digest.new_messages, chats: digest.chats, still_triaging: digest.triaging },
    handled_for_user: digest.handled,
    waiting_for_user: { count: pending.length, items: formatUntrustedContent(pending.slice(0, 20), "external_message") },
    active_chats: {
      shown: active.length, of: digest.chats,
      hint: bt("b.pi.brain.brainReadTools.11"),
      items: formatUntrustedContent(active, "external_message")
    }
  };
}

function inboxChatRead(db: RunnerDatabase, chatId: number, limit: number) {
  const chat = getInboxChat(db, chatId);
  if (!chat) return { message: bt("b.pi.brain.brainReadTools.12", { chatId }) };
  if (effectiveTier(db, chat) === "excluded") return { message: bt("b.pi.brain.brainReadTools.13") };
  const messages = listInboxChatMessages(db, chat.id, { limit: Math.min(limit, 50), newestFirst: true }).map((row) => ({
    id: row.id, at: row.occurred_at, sender: row.actor || row.sender_key, is_self: row.is_self, text: Array.from(row.content).slice(0, 300).join("")
  }));
  const decisions = listInboxDecisions(db, chat.id, 10).map((row) => ({
    at: row.created_at, conclusion: row.conclusion, reason: row.reason, purpose: row.purpose, proposal_id: row.proposal_id || undefined,
    event_ids: row.event_ids
  }));
  return {
    chat: { id: chat.id, source: chat.source, type: chat.chat_type, project_id: chat.project_id },
    content: formatUntrustedContent({ chat_label: chat.label, messages, decisions }, "external_message")
  };
}

function feedRead(db: RunnerDatabase, cardId?: string, kind?: string) {
  const feed = projectAppFeed(db);
  const cards = feed.page.items.flatMap((item) => item.type === "card" ? [item.card] : []);
  if (!cardId) {
    const selected = cards.filter((card) => !kind || card.kind === kind)
      .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at)).slice(0, 30);
    return {
      status: feed.page.status,
      cards: formatUntrustedContent(selected.map((card) => ({ id: card.id, kind: card.kind, label: card.label, headline: card.headline, updated_at: card.updated_at })), "external_message")
    };
  }
  const id = cardId.replace(/^card:/, "");
  const card = cards.find((item) => item.id === id);
  if (!card) return { message: bt("b.pi.brain.brainReadTools.14", { id }) };
  const target = feed.targets.get(id);
  return {
    id: card.id, kind: card.kind, label: card.label, risk: card.risk, updated_at: card.updated_at,
    target: target ? { kind: target.kind, id: target.id, issue_id: target.issueId } : undefined,
    content: formatUntrustedContent({ headline: card.headline, source: card.source, body: card.body, facts: card.facts, evidence: card.evidence }, "external_message")
  };
}

function personLookup(db: RunnerDatabase, query: string) {
  const needle = query.trim().toLowerCase();
  const people = circlePeople(db).filter((person) => person.name.toLowerCase().includes(needle)).slice(0, 5);
  if (people.length === 0) return { message: bt("b.pi.brain.brainReadTools.15", { value: query.trim() }) };
  return {
    people: formatUntrustedContent(people.map((person) => ({
      name: person.name, source: person.source, last_at: person.last_at, chats: person.chats, messages: person.messages,
      title: person.title, departments: person.departments, relation: person.relation_label,
      projects: person.projects, memories: person.memories.map((memory) => memory.content).slice(0, 8),
      recent_topics: person.topics.slice(0, 6)
    })), "external_message")
  };
}
