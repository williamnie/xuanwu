/**
 * TD-5 第 3 节：待我处理里的 Inbox 事项（来源 `inbox`）。
 *
 * - 提案：`pi_action_proposals.origin = inbox` 且仍为 `proposed` 的回复草稿 / 提醒 / triage issue；
 * - 待办：`attention_inbox_items.kind = todo`、`status = new`；
 * - 放开提示：`primary_intent = inbox_autonomy_suggestion`、`status = new`（TD-3 A4）；
 * - 工程活：Pi 从消息建好、还在 triage 的 issue（commandCenterEngineeringItems.ts）。
 *
 * 待办与放开提示原本也会作为通用 Attention 出现；它们在这里有专门的卡片，所以 Attention 来源要排除
 * 同一批条目（`isInboxOwnedAttention`），避免一件事出现两张卡。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { getInboxChatMessagesByIds } from "../../db/repositories/inbox/inboxEvents.ts";
import { listActionProposals, type ActionProposalRecord } from "../../db/repositories/pi/actionProposals.ts";
import type { AttentionRecord } from "../../domain/attention/contracts.ts";
import { isInboxProposal, isReleasableInboxAction, proposalChat } from "../../pi/actions/inboxAutonomy.ts";
import { INBOX_AUTONOMY_SUGGESTION_INTENT } from "../../pi/actions/inboxAutonomyRecords.ts";
import { INBOX_PROJECT_BINDING_SUGGESTION_INTENT, isStaleProjectBindingSuggestion } from "../../pi/inbox/projectBindingSuggestion.ts";
import { getAttentionInboxItem } from "../../db/repositories/intakeRuns.ts";
import { cleanString } from "../../util/values.ts";
import type { InboxItem } from "./commandCenterInbox.ts";
import { readEngineeringItems } from "./commandCenterEngineeringItems.ts";
import { cardSnoozed, proposalCardId } from "../../app/cardIdentity.ts";

export type InboxCardKind = "reply_draft" | "reminder" | "triage_issue" | "todo" | "autonomy_suggestion" | "project_binding_suggestion" | "engineering";

const PROPOSAL_KINDS: Record<string, InboxCardKind> = {
  "message.reply_draft": "reply_draft",
  "reminder.create": "reminder",
  "issue.create": "triage_issue"
};
const OWNED_INTENTS = new Set(["todo", INBOX_AUTONOMY_SUGGESTION_INTENT, INBOX_PROJECT_BINDING_SUGGESTION_INTENT]);
const QUOTE_LIMIT = 600;

type JsonObject = Record<string, unknown>;
type AttentionRow = {
  id: number; title: string; summary: string; kind: string; primary_intent: string; evidence_refs_json: string;
  schema_item_json: string; status: string; created_at: string; updated_at: string; source: string;
};

export function readInboxPersonalItems(db: RunnerDatabase, now = new Date()): InboxItem[] {
  return [...readEngineeringItems(db), ...proposalItems(db), ...attentionItems(db)].filter(item => {
    const proposalId = cleanString(item.inbox?.proposal_id);
    const id = proposalId ? proposalCardId(db, proposalId)
      : item.inbox?.kind === "project_binding_suggestion" ? `binding:${item.inbox?.attention_item_id}` : `todo:${item.inbox?.attention_item_id}`;
    return !cardSnoozed(db, id, now);
  });
}

/** 已由 `inbox` 来源呈现的 Attention 条目（待办、放开提示），Attention 来源不再重复列出。 */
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
        purpose: cleanString(payload.purpose),
        draft: cleanString(payload.draft),
        // triage issue 的正文，用户"编辑"时预填到新建任务的目标里。
        body: kind === "triage_issue" ? cleanString(payload.body) : "",
        due_at: cleanString(payload.due_at),
        risk: action.risk,
        project_id: projectId,
        project_confirmation_required: payload.project_confirmation_required === true,
        // TD-3 第 1 节：锁定为问的动作（回复、非 triage 的 issue 等）不给"批准，以后同类自动"。
        releasable: releasable(action.type, payload),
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
  const rows = db.sqlite.query<AttentionRow, [string, string]>(
    `select id, title, summary, kind, primary_intent, evidence_refs_json, schema_item_json, status, created_at, updated_at, source
       from attention_inbox_items
      where status='new' and (kind='todo' or primary_intent in (?, ?))
      order by created_at desc, id desc`
  ).all(INBOX_AUTONOMY_SUGGESTION_INTENT, INBOX_PROJECT_BINDING_SUGGESTION_INTENT);
  return rows.flatMap((row): InboxItem[] => {
    const schema = parseObject(row.schema_item_json);
    if (row.primary_intent === INBOX_PROJECT_BINDING_SUGGESTION_INTENT) {
      // 会话已绑定、被排除或项目没了：旧建议不再出卡（与 GET /api/pi/inbox/project-binding-suggestions 一致）。
      const record = getAttentionInboxItem(db, row.id);
      return record && !isStaleProjectBindingSuggestion(db, record) ? [bindingSuggestionItem(db, row, schema)] : [];
    }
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
        kind: suggestion ? "autonomy_suggestion" : "todo",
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

/** T6.2：会话绑定项目的建议（任务 D），照放开提示的卡片输出。 */
function bindingSuggestionItem(db: RunnerDatabase, row: AttentionRow, schema: JsonObject): InboxItem {
  const chatId = Number(schema.inbox_chat_id ?? 0);
  const chat = Number.isSafeInteger(chatId) && chatId > 0 ? getInboxChat(db, chatId) : null;
  const projectId = cleanString(schema.project_id);
  return {
    key: `inbox:binding:${row.id}`,
    source: "inbox" as const,
    actionable: true,
    occurred_at: row.created_at,
    work_id: null,
    attention_id: null,
    project_id: projectId || null,
    inbox: {
      kind: "project_binding_suggestion",
      attention_item_id: row.id,
      title: row.title,
      summary: row.summary,
      project_id: projectId,
      project_name: cleanString(schema.project_name),
      chat: chat ? { id: chat.id, label: chat.label || chat.chat_key, source: chat.source } : null
    }
  };
}

function parseObject(value: string): JsonObject {
  try {
    const parsed = JSON.parse(value || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as JsonObject : {};
  } catch {
    return {};
  }
}
