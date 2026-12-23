import { selfStartFromPayload } from "../../pi/actions/inboxSelfStart.ts";
/**
 * TD-5 第 3 节：待我处理里的 Inbox 事项（来源 `inbox`）。
 *
 * - 提案：`pi_action_proposals.origin = inbox` 且仍为 `proposed` 的回复草稿 / 提醒 / triage issue；
 * - 待办：`attention_inbox_items.kind = todo`、`status = new`（只给 App 动态出卡；网页由 commandCenterInbox.ts 滤掉，只在「待办」一节）；
 * - 放开提示：`primary_intent = inbox_autonomy_suggestion`、`status = new`（TD-3 A4）；
 * - 工程活：Pi 从消息建好、还在 triage 的 issue（commandCenterEngineeringItems.ts）。
 *
 * 待办与放开提示原本也会作为通用 Attention 出现；它们在这里有专门的卡片，所以 Attention 来源要排除
 * 同一批条目（`isInboxOwnedAttention`），避免一件事出现两张卡。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { OWN_SESSION_DONE_INTENT, ownSessionDoneMessage, readOwnSessionDone } from "../../pi/ownSessions/ownSessionDone.ts";
import { OWN_SESSION_LINK_INTENT, linkChoices, ownSessionLinkMessage, readOwnSessionLink } from "../../pi/ownSessions/ownSessionLinkItem.ts";
import { PRECEDENT_ASK_INTENT, precedentAskChoices, precedentAskMessage, readPrecedentAsk } from "../../pi/precedents/precedentAskItem.ts";
import { readTodoOffer, TODO_OFFER_INTENT, todoOfferBody } from "../../pi/inbox/todoOffer.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { getInboxChatMessagesByIds } from "../../db/repositories/inbox/inboxEvents.ts";
import { listActionProposals, type ActionProposalRecord } from "../../db/repositories/pi/actionProposals.ts";
import type { AttentionRecord } from "../../domain/attention/contracts.ts";
import { isInboxProposal, isReleasableInboxAction, proposalChat } from "../../pi/actions/inboxAutonomy.ts";
import { inboxAutonomyActionType } from "../../pi/actions/inboxAutonomySkill.ts";
import { skillRunBody } from "../../app/skillCards.ts";
import { RULE_SUGGESTION_INTENT } from "../../pi/memory/ruleSuggestions.ts";
import { INBOX_AUTONOMY_SUGGESTION_INTENT } from "../../pi/actions/inboxAutonomyRecords.ts";
import { cleanString, type JsonObject } from "../../util/values.ts";
import type { InboxItem } from "./commandCenterInbox.ts";
import { readEngineeringItems } from "./commandCenterEngineeringItems.ts";
import { listOpenMatters, ownWorkOn } from "../../pi/backstop/openMatters.ts";
import { bt } from "../../i18n/text.ts";
import { cardSnoozed, proposalCardId } from "../../app/cardIdentity.ts";
import { parseObject } from "../../util/json.ts";

export type InboxCardKind = "reply_draft" | "reminder" | "triage_issue" | "todo" | "autonomy_suggestion" | "engineering" | "rule_suggestion" | "skill_run";

const PROPOSAL_KINDS: Record<string, InboxCardKind> = {
  "message.reply_draft": "reply_draft",
  "reminder.create": "reminder",
  "issue.create": "triage_issue",
  // ADR-XW-0101：分拣命中业务技能后的「按技能办」。
  "skill.run": "skill_run"
};
const OWNED_INTENTS = new Set(["todo", INBOX_AUTONOMY_SUGGESTION_INTENT, RULE_SUGGESTION_INTENT, OWN_SESSION_LINK_INTENT, OWN_SESSION_DONE_INTENT, PRECEDENT_ASK_INTENT, TODO_OFFER_INTENT]);
const QUOTE_LIMIT = 600;

type AttentionRow = {
  id: number; title: string; summary: string; kind: string; primary_intent: string; evidence_refs_json: string;
  schema_item_json: string; status: string; created_at: string; updated_at: string; source: string;
};

export function readInboxPersonalItems(db: RunnerDatabase, now = new Date()): InboxItem[] {
  const working = workingNotes(db, now);
  return [...readEngineeringItems(db), ...proposalItems(db), ...attentionItems(db)].map(item => {
    const note = working.get(matterRef(item.inbox));
    return note && item.inbox ? { ...item, inbox: { ...item.inbox, working: note } } : item;
  }).filter(item => {
    const proposalId = cleanString(item.inbox?.proposal_id);
    const id = proposalId ? proposalCardId(db, proposalId)
      : `todo:${item.inbox?.attention_item_id}`;
    return !cardSnoozed(db, id, now);
  });
}

/** ADR-XW-0103 §6.1：用户自己的会话里好像已经在做的，卡上说一句；卡片照出。 */
function workingNotes(db: RunnerDatabase, now: Date): Map<string, string> {
  return new Map(listOpenMatters(db, now, 1).flatMap((item): Array<[string, string]> => {
    const work = ownWorkOn(db, item, now);
    return work ? [[item.ref, bt("b.pi.backstop.working", { title: work.title || "Codex / Claude" })]] : [];
  }));
}

function matterRef(inbox: InboxItem["inbox"]): string {
  if (inbox?.kind === "engineering") return `issue:${inbox.issue_id}`;
  return inbox?.proposal_id ? `proposal:${inbox.proposal_id}` : `attention:${inbox?.attention_item_id}`;
}

/** 已由 `inbox` 来源呈现的 Attention 条目（待办、放开提示、规矩建议、会话关联卡），Attention 来源不再重复列出。 */
export function isInboxOwnedAttention(item: Pick<AttentionRecord, "reason_code" | "source_refs">): boolean {
  return OWNED_INTENTS.has(item.reason_code) && item.source_refs.some((ref) => ref.authority === "attention_inbox_items");
}

function proposalItems(db: RunnerDatabase): InboxItem[] {
  return listActionProposals(db, { status: "proposed" }).filter(isInboxProposal).flatMap((proposal) => {
    const action = proposal.actions[0];
    const kind = action ? PROPOSAL_KINDS[action.type] : undefined;
    if (!action || !kind || proposal.actions.length !== 1) return [];
    const payload = action.payload ?? {};
    const chat = proposalChat(db, proposal);
    const projectId = cleanString(payload.project_id);
    return [{
      key: `inbox:proposal:${proposal.id}`,
      source: "inbox",
      actionable: true,
      occurred_at: proposal.created_at,
      work_id: null,
      attention_id: null,
      project_id: projectId || null,
      inbox: {
        kind,
        proposal_id: proposal.id,
        action_type: action.type,
        title: cleanString(payload.title) || proposal.summary,
        summary: proposal.summary,
        reason: action.rationale,
        ...(payload.self_start ? { self_start: selfStartFromPayload(payload.self_start) } : {}),
        purpose: cleanString(payload.purpose),
        draft: cleanString(payload.draft),
        // triage issue 的正文，用户"编辑"时预填到新建任务的目标里。
        body: kind === "triage_issue" ? cleanString(payload.body) : kind === "skill_run" ? skillRunBody(payload, action.error) : "",
        due_at: cleanString(payload.due_at),
        risk: action.risk,
        project_id: projectId,
        project_confirmation_required: payload.project_confirmation_required === true,
        // TD-3 第 1 节：锁定为问的动作（回复、非 triage 的 issue 等）不给"批准，以后同类自动"。
        releasable: releasable(inboxAutonomyActionType(action), payload),
        chat: chat ? { id: chat.id, label: chat.label || chat.chat_key, source: chat.source } : null,
        quote: kind === "reply_draft" && chat ? quoteText(db, chat.id, proposal) : ""
      }
    }];
  });
}

function releasable(actionType: string, payload: JsonObject): boolean {
  if (!isReleasableInboxAction(actionType)) return false;
  return actionType !== "issue.create" || (cleanString(payload.status) || "triage") === "triage";
}

/** 回复草稿引用对方原话：结论覆盖的他人消息（按时间），截断到 600 字。 */
function quoteText(db: RunnerDatabase, chatId: number, proposal: ActionProposalRecord): string {
  const ids = proposal.evidence_refs.map((ref) => /^external_event:(\d+)$/.exec(ref)?.[1]).filter(Boolean).map(Number);
  const text = getInboxChatMessagesByIds(db, chatId, ids)
    .filter((message) => !message.is_self)
    .map((message) => cleanString(message.content))
    .filter(Boolean)
    .join("\n");
  return text.length > QUOTE_LIMIT ? `${text.slice(0, QUOTE_LIMIT)}…` : text;
}

function attentionItems(db: RunnerDatabase): InboxItem[] {
  const rows = db.sqlite.query<AttentionRow, string[]>(
    `select id, title, summary, kind, primary_intent, evidence_refs_json, schema_item_json, status, created_at, updated_at, source
       from attention_inbox_items
      where status='new' and (kind='todo' or primary_intent in (?, ?, ?, ?, ?, ?))
        -- 「先不做」记下的待办只在待办列表里，不出卡。
        and not (kind='todo' and json_valid(schema_item_json) and coalesce(json_extract(schema_item_json, '$.deferred'), 0)=1)
      order by created_at desc, id desc`
  ).all(INBOX_AUTONOMY_SUGGESTION_INTENT, RULE_SUGGESTION_INTENT, OWN_SESSION_LINK_INTENT, OWN_SESSION_DONE_INTENT, PRECEDENT_ASK_INTENT, TODO_OFFER_INTENT);
  return rows.flatMap((row): InboxItem[] => {
    const schema = parseObject(row.schema_item_json);
    if (row.primary_intent === OWN_SESSION_LINK_INTENT) return ownSessionLinkItem(db, row);
    if (row.primary_intent === PRECEDENT_ASK_INTENT) return precedentAskItem(db, row);
    if (row.primary_intent === OWN_SESSION_DONE_INTENT) return ownSessionDoneItem(db, row);
    if (row.primary_intent === TODO_OFFER_INTENT) return todoOfferItem(db, row);
    const suggestion = row.primary_intent === INBOX_AUTONOMY_SUGGESTION_INTENT;
    const chatId = Number(schema.inbox_chat_id ?? 0);
    const chat = Number.isSafeInteger(chatId) && chatId > 0 ? getInboxChat(db, chatId) : null;
    return [{
      key: `inbox:${suggestion ? "suggestion" : "todo"}:${row.id}`,
      source: "inbox" as const,
      actionable: true,
      occurred_at: row.created_at,
      work_id: null,
      attention_id: null,
      project_id: null,
      inbox: {
        kind: row.primary_intent === RULE_SUGGESTION_INTENT ? "rule_suggestion" : suggestion ? "autonomy_suggestion" : "todo",
        attention_item_id: row.id,
        title: row.title,
        summary: row.summary,
        due_at: cleanString(schema.due_at),
        risk: cleanString(schema.risk),
        rule_id: suggestion ? Number(schema.autonomy_rule_id ?? 0) : 0,
        action_type: cleanString(schema.action_type),
        chat: chat ? { id: chat.id, label: chat.label || chat.chat_key, source: chat.source } : null
      }
    }];
  });
}

/** ADR-XW-0102：会话关联卡，带玄武要说的话、你的会话和可选的处理方式。 */
function ownSessionLinkItem(db: RunnerDatabase, row: AttentionRow): InboxItem[] {
  const current = readOwnSessionLink(db, row.id);
  if (!current) return [];
  const chat = getInboxChat(db, current.link.inbox_chat_id);
  const message = ownSessionLinkMessage(db, current.link);
  return [{
    key: `inbox:own_session_link:${row.id}`, source: "inbox" as const, actionable: true, occurred_at: row.created_at,
    work_id: null, attention_id: null, project_id: null,
    inbox: {
      kind: "own_session_link", attention_item_id: row.id, title: message.headline, summary: message.body,
      session: message.session, session_key: current.link.session_key, done: current.link.done,
      choices: linkChoices(db, current.link), risk: "low",
      chat: chat ? { id: chat.id, label: chat.label || chat.chat_key, source: chat.source } : null
    }
  }];
}

/** ADR-XW-0103 §7.3：和以往的做法对不上时的确认卡。 */
function precedentAskItem(db: RunnerDatabase, row: AttentionRow): InboxItem[] {
  const current = readPrecedentAsk(db, row.id);
  if (!current) return [];
  const chat = getInboxChat(db, current.ask.inbox_chat_id);
  const message = precedentAskMessage(db, current.ask);
  return [{
    key: `inbox:precedent_ask:${row.id}`, source: "inbox" as const, actionable: true, occurred_at: row.created_at,
    work_id: null, attention_id: null, project_id: null,
    inbox: {
      kind: "precedent_ask", attention_item_id: row.id, title: message.headline, summary: message.body,
      quote: message.quote.length > QUOTE_LIMIT ? `${message.quote.slice(0, QUOTE_LIMIT)}…` : message.quote,
      choices: precedentAskChoices(current.ask), risk: "low",
      chat: chat ? { id: chat.id, label: chat.label || chat.chat_key, source: chat.source } : null
    }
  }];
}

/** ADR-XW-0104 §7：你在聊天里答应了要去做的事，问要不要记成待办。 */
function todoOfferItem(db: RunnerDatabase, row: AttentionRow): InboxItem[] {
  const current = readTodoOffer(db, row.id);
  if (!current) return [];
  const chat = getInboxChat(db, current.offer.inbox_chat_id);
  return [{
    key: `inbox:todo_offer:${row.id}`, source: "inbox" as const, actionable: true, occurred_at: row.created_at,
    work_id: null, attention_id: null, project_id: null,
    inbox: {
      kind: "todo_offer", attention_item_id: row.id, title: current.offer.todo, summary: todoOfferBody(db, current.offer), quote: current.offer.said, risk: "low",
      chat: chat ? { id: chat.id, label: chat.label || chat.chat_key, source: chat.source } : null
    }
  }];
}

/** ADR-XW-0102 §4.4：你已经在自己的会话里做了的事，问你要不要关掉。 */
function ownSessionDoneItem(db: RunnerDatabase, row: AttentionRow): InboxItem[] {
  const current = readOwnSessionDone(db, row.id);
  if (!current) return [];
  const message = ownSessionDoneMessage(db, current.done);
  return [{
    key: `inbox:own_session_done:${row.id}`, source: "inbox" as const, actionable: true, occurred_at: row.created_at,
    work_id: null, attention_id: null, project_id: null,
    inbox: {
      kind: "own_session_done", attention_item_id: row.id, title: message.headline, summary: message.body,
      session: message.session, session_key: current.done.session_key, target_kind: current.done.target.kind, risk: "low", chat: null
    }
  }];
}

