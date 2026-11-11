/**
 * TD-1 7.4 第 3 条：用户对同一会话多次确认同一项目后，提示一次"把这个会话绑定到项目"。
 * 仿 TD-3 第 6 节的放开提示（`inboxAutonomyRecords.ts`）：系统只写 Attention 条目和审计，**不绑定**；
 * 用户点了才写 `user_bound`，与会话页手动绑定是同一个写入（`setInboxChatProjectBinding`）。
 *
 * - 证据：`listUserProjectConfirmations`（用户本人批准、已建成的 triage issue，按最终项目分组）。
 * - 触发：只有一个项目有确认，且次数 ≥ `PROJECT_BINDING_SUGGEST_MIN_CONFIRMATIONS`；会话已绑定、档位为
 *   excluded、项目已不存在时不提示。同一会话有一条没处理的提示时不再提。
 * - 载体：`attention_inbox_items`（`primary_intent = inbox_project_binding_suggestion`），不新建表。
 * - 不用了：同一会话 + 项目 7 天内不再提示。按审计里最近一次 decline 算（`action_id` 有索引）。
 * - 评估是确定性代码加几条带索引的查询，不调模型，可以反复调用（幂等）。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { createContextBundle } from "../../db/repositories/contextBundles.ts";
import { getInboxChat, setInboxChatProjectBinding, type InboxChatRecord } from "../../db/repositories/inbox/inboxChats.ts";
import { latestCounterpartSenderKey } from "../../db/repositories/inbox/inboxEvents.ts";
import { findInboxPerson } from "../../db/repositories/inbox/inboxPeople.ts";
import { isUserApprover, listUserProjectConfirmations, type ProjectConfirmation } from "../../db/repositories/inbox/inboxProjectConfirmations.ts";
import {
  createAttentionInboxItem, createIntakeRun, getAttentionInboxItem, updateAttentionInboxItemStatus, type AttentionInboxItemRecord
} from "../../db/repositories/intakeRuns.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { createPiActionEvent, listPiActionEvents } from "../../db/repositories/pi/actions.ts";
import { getProject, type Project } from "../../db/repositories/projects.ts";
import { isInboxProposal, proposalChat } from "../actions/inboxAutonomy.ts";
import { resolveInboxTier } from "./inboxTier.ts";
import { isSystemAccountChat } from "./systemAccounts.ts";
import { cleanString } from "../../util/values.ts";

export const INBOX_PROJECT_BINDING_SUGGESTION_INTENT = "inbox_project_binding_suggestion";
export const INBOX_PROJECT_BINDING_SUGGESTION_SHOWN_EVENT = "inbox.project_binding_suggestion_shown";
export const INBOX_PROJECT_BINDING_SUGGESTION_RESPONSE_EVENT = "inbox.project_binding_suggestion_response";
export const INBOX_PROJECT_BINDING_SUGGESTION_CLOSED_EVENT = "inbox.project_binding_suggestion_closed";
export const INBOX_PROJECT_BINDING_SKILL_ID = "inbox.project_binding.v1";
/** 同一项目至少几次用户确认才提示（TD-1 7.4："两次确认同一项目"）。 */
export const PROJECT_BINDING_SUGGEST_MIN_CONFIRMATIONS = 2;
/** 点"不用了"后同一会话 + 项目多久不再提示。 */
export const PROJECT_BINDING_SUGGEST_COOLDOWN_MS = 7 * 24 * 60 * 60_000;

const SYSTEM_ACTOR = "inbox_binding";
const SCHEMA_VERSION = "xw.inbox-project-binding.v1";

export class ProjectBindingSuggestionError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export type ProjectBindingSuggestionView = {
  id: number; title: string; summary: string; created_at: string;
  chat: { id: number; label: string; source: string } | null;
  project: { id: string; name: string } | null;
  confirmations: number;
};

export type ProjectBindingResponse = {
  applied: boolean; chat_id: number; project_id: string; status: "actioned" | "ignored"; reason: string;
};

/** 用户批准 Inbox 提案之后调用：找到会话并评估。失败只记日志，不影响批准本身。 */
export function suggestProjectBindingAfterApproval(db: RunnerDatabase, proposalId: string, now = new Date()): number {
  try {
    const proposal = getActionProposal(db, proposalId);
    if (!isInboxProposal(proposal) || proposal!.status !== "approved") return 0;
    if (!proposal!.actions.some((action) => action.type === "issue.create")) return 0;
    const chat = proposalChat(db, proposal!);
    return chat ? maybeSuggestChatProjectBinding(db, chat.id, now) : 0;
  } catch (error) {
    console.warn("[inbox] project binding suggestion failed:", error instanceof Error ? error.message : error);
    return 0;
  }
}

/** 评估一个会话。返回新建的 Attention 条目 id，未提示时为 0。 */
export function maybeSuggestChatProjectBinding(db: RunnerDatabase, chatId: number, now = new Date()): number {
  // 在读取现有建议之前取得 SQLite 写锁，确保不同连接不会为同一会话同时创建。
  return db.transaction(() => evaluateChatProjectBinding(db, chatId, now)).immediate();
}

function evaluateChatProjectBinding(db: RunnerDatabase, chatId: number, now: Date): number {
  const chat = getInboxChat(db, chatId);
  if (!chat) return 0;
  const candidate = bindingCandidate(db, chat);
  const open = openSuggestionItems(db).filter((item) => schemaChatId(item) === chat.id);
  let alreadyOpen = false;
  for (const item of open) {
    if (!alreadyOpen && candidate && schemaProjectId(item) === candidate.project.id) { alreadyOpen = true; continue; }
    closeStale(db, item, chat, now);
  }
  if (!candidate || alreadyOpen || recentlyDeclined(db, chat.id, candidate.project.id, now)) return 0;
  if (candidate.confirmation.event_ids.length === 0) return 0;

  const label = chatLabel(chat);
  const name = candidate.project.name || candidate.project.id;
  const { confirmation } = candidate;
  const bundle = createContextBundle(db, {
    source: chat.source, created_by: "system", reason: "inbox_project_binding_suggestion", trigger: "continuous",
    event_refs: confirmation.event_ids, window: { from: now.toISOString(), to: now.toISOString() },
    source_query: { inbox_chat_id: chat.id, project_id: candidate.project.id, proposal_ids: confirmation.proposal_ids }
  }, now);
  const run = createIntakeRun(db, {
    bundle_id: bundle.id, skill_id: INBOX_PROJECT_BINDING_SKILL_ID, status: "succeeded",
    input_summary: { inbox_chat_id: chat.id, project_id: candidate.project.id, confirmations: confirmation.count }
  }, now);
  const item = createAttentionInboxItem(db, {
    source: chat.source, bundle_id: bundle.id, intake_run_id: run.id,
    title: `把「${label}」绑定到项目 ${name}？`,
    summary: `把「${label}」绑定到项目 ${name}？以后这个会话的工程活都归这个项目。你已经 ${confirmation.count} 次把这个会话的 issue 批准建在 ${name}。`,
    primary_intent: INBOX_PROJECT_BINDING_SUGGESTION_INTENT, suggested_actions: ["bind_chat_project", "dismiss"], confidence: 1,
    evidence_refs: confirmation.event_ids.map((id) => `external_event:${id}`),
    schema_item: {
      inbox_chat_id: chat.id, project_id: candidate.project.id, project_name: name,
      confirmations: confirmation.count, proposal_ids: confirmation.proposal_ids
    }
  }, now);
  createPiActionEvent(db, {
    action_id: subject(chat.id), project_id: candidate.project.id, actor: SYSTEM_ACTOR,
    event_type: INBOX_PROJECT_BINDING_SUGGESTION_SHOWN_EVENT, decision: "suggest",
    reason: `${confirmation.count} user confirmations >= ${PROJECT_BINDING_SUGGEST_MIN_CONFIRMATIONS}`,
    payload_json: JSON.stringify({
      schema_version: SCHEMA_VERSION, chat_id: chat.id, project_id: candidate.project.id, attention_item_id: item.id,
      confirmations: confirmation.count, proposal_ids: confirmation.proposal_ids
    })
  });
  return item.id;
}

/** 用户回应：接受即绑定（`user_bound`），不用了只记审计；对应 Attention 条目结束。 */
export function respondProjectBindingSuggestion(
  db: RunnerDatabase, itemId: number, accept: boolean, actor: string, now = new Date()
): ProjectBindingResponse {
  const user = userActor(actor);
  const item = getAttentionInboxItem(db, itemId);
  if (!item || item.primary_intent !== INBOX_PROJECT_BINDING_SUGGESTION_INTENT) {
    throw new ProjectBindingSuggestionError(404, "绑定提示不存在");
  }
  if (item.status !== "new") throw new ProjectBindingSuggestionError(409, "这条提示已经处理过");
  const chat = getInboxChat(db, schemaChatId(item));
  const projectId = schemaProjectId(item);
  const project = projectId ? getProject(db, projectId) : null;
  let result: Omit<ProjectBindingResponse, "chat_id" | "project_id">;
  if (!accept) result = { applied: false, status: "ignored", reason: "user_declined" };
  else if (!chat || !project) result = { applied: false, status: "ignored", reason: "chat_or_project_missing" };
  else if (chat.project_binding === "user_bound" && chat.project_id !== "") {
    result = chat.project_id === projectId
      ? { applied: false, status: "actioned", reason: "already_bound" }
      : { applied: false, status: "ignored", reason: "bound_elsewhere" };
  } else if (bindingCandidate(db, chat)?.project.id !== projectId) {
    result = { applied: false, status: "ignored", reason: "no_longer_applies" };
  } else {
    setInboxChatProjectBinding(db, chat.id, projectId, now);
    // 与会话页手动绑定同一种审计（piInboxRequest.audit 的形状），多记一个 via。
    createPiActionEvent(db, {
      action_id: `inbox-chat:${chat.id}:${crypto.randomUUID()}`, actor: user, event_type: "inbox.chat_project_bound",
      reason: "user accepted the project binding suggestion",
      payload_json: JSON.stringify({
        schema_version: "xw.inbox-audit.v1", source: "inbox_http", via: "suggestion", attention_item_id: item.id,
        chat_id: chat.id, chat_source: chat.source, before: { project_id: chat.project_id, binding: chat.project_binding },
        after: { project_id: projectId, binding: "user_bound" }
      }),
      result_json: JSON.stringify({ status: "applied" })
    });
    result = { applied: true, status: "actioned", reason: "user_accepted" };
  }
  updateAttentionInboxItemStatus(db, item.id, result.status, now);
  const chatId = chat?.id ?? schemaChatId(item);
  createPiActionEvent(db, {
    action_id: subject(chatId), project_id: projectId, actor: user, event_type: INBOX_PROJECT_BINDING_SUGGESTION_RESPONSE_EVENT,
    decision: accept ? "accept" : "decline", reason: result.reason,
    payload_json: JSON.stringify({
      schema_version: SCHEMA_VERSION, chat_id: chatId, project_id: projectId, attention_item_id: item.id, applied: result.applied
    })
  });
  return { ...result, chat_id: chatId, project_id: projectId };
}

/** 还没处理的绑定提示（给待我处理 / App 用）。 */
export function listOpenProjectBindingSuggestions(db: RunnerDatabase): ProjectBindingSuggestionView[] {
  return openSuggestionItems(db).flatMap((item) => {
    const chat = getInboxChat(db, schemaChatId(item));
    const candidate = chat && bindingCandidate(db, chat);
    if (!candidate || candidate.project.id !== schemaProjectId(item)) return [];
    const { project } = candidate;
    return [{
      id: item.id, title: item.title, summary: item.summary, created_at: item.created_at,
      chat: { id: chat.id, label: chatLabel(chat), source: chat.source },
      project: { id: project.id, name: project.name || project.id },
      confirmations: Number((item.schema_item as Record<string, unknown>).confirmations ?? 0)
    }];
  });
}

/** 旧提醒也要按当前会话状态校验，避免前端通用 Attention 继续提示已失效的绑定。 */
export function isStaleProjectBindingSuggestion(db: RunnerDatabase, item: AttentionInboxItemRecord): boolean {
  if (item.status !== "new" || item.primary_intent !== INBOX_PROJECT_BINDING_SUGGESTION_INTENT) return false;
  const chat = getInboxChat(db, schemaChatId(item));
  return !chat || bindingCandidate(db, chat)?.project.id !== schemaProjectId(item);
}

function bindingCandidate(db: RunnerDatabase, chat: InboxChatRecord): { project: Project; confirmation: ProjectConfirmation } | null {
  if (chat.project_binding === "user_bound" && chat.project_id !== "") return null;
  if (effectiveTier(db, chat) === "excluded") return null;
  const confirmations = listUserProjectConfirmations(db, chat.id);
  if (confirmations.length !== 1) return null;
  const confirmation = confirmations[0]!;
  if (confirmation.count < PROJECT_BINDING_SUGGEST_MIN_CONFIRMATIONS) return null;
  const project = getProject(db, confirmation.project_id);
  return project ? { project, confirmation } : null;
}

/** 与会话列表的生效档位同一解析（不含插件默认档位：被插件默认排除的会话本来就不会有分拣提案）。 */
export function effectiveTier(db: RunnerDatabase, chat: InboxChatRecord): string {
  const counterpart = chat.chat_type === "direct" ? latestCounterpartSenderKey(db, chat.id) : "";
  const person = counterpart ? findInboxPerson(db, chat.source, counterpart) : null;
  return resolveInboxTier({
    chatType: chat.chat_type, chatOverride: chat.tier_override, personOverride: person?.tier_override ?? "",
    systemAccount: isSystemAccountChat(chat.chat_type, chat.label, person?.display_name)
  }).tier;
}

/** 会话已经绑定、项目没了或别的项目也有确认：没处理的旧提示由系统关掉（不算用户"不用了"）。 */
function closeStale(db: RunnerDatabase, item: AttentionInboxItemRecord, chat: InboxChatRecord, now: Date): void {
  const projectId = schemaProjectId(item);
  const bound = chat.project_binding === "user_bound" && chat.project_id === projectId;
  updateAttentionInboxItemStatus(db, item.id, bound ? "actioned" : "ignored", now);
  createPiActionEvent(db, {
    action_id: subject(chat.id), project_id: projectId, actor: SYSTEM_ACTOR, event_type: INBOX_PROJECT_BINDING_SUGGESTION_CLOSED_EVENT,
    decision: "close", reason: bound ? "chat_bound" : "no_longer_applies",
    payload_json: JSON.stringify({ schema_version: SCHEMA_VERSION, chat_id: chat.id, project_id: projectId, attention_item_id: item.id })
  });
}

function recentlyDeclined(db: RunnerDatabase, chatId: number, projectId: string, now: Date): boolean {
  const since = now.getTime() - PROJECT_BINDING_SUGGEST_COOLDOWN_MS;
  return listPiActionEvents(db, { actionId: subject(chatId), eventType: INBOX_PROJECT_BINDING_SUGGESTION_RESPONSE_EVENT })
    .some((event) => event.decision === "decline" && event.project_id === projectId && Date.parse(event.created_at) > since);
}

/** status='new' 走 idx_attention_inbox_items_status；没处理的提示很少。 */
function openSuggestionItems(db: RunnerDatabase): AttentionInboxItemRecord[] {
  return db.sqlite.query<{ id: number }, [string]>(
    "select id from attention_inbox_items where status='new' and primary_intent=? order by created_at desc, id desc"
  ).all(INBOX_PROJECT_BINDING_SUGGESTION_INTENT)
    .map((row) => getAttentionInboxItem(db, row.id))
    .filter((item): item is AttentionInboxItemRecord => item !== null);
}

function schemaChatId(item: AttentionInboxItemRecord): number {
  const id = Number((item.schema_item as Record<string, unknown>).inbox_chat_id ?? 0);
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
}

function schemaProjectId(item: AttentionInboxItemRecord): string {
  return cleanString((item.schema_item as Record<string, unknown>).project_id);
}

function chatLabel(chat: InboxChatRecord): string {
  return chat.label || chat.chat_key;
}

function subject(chatId: number): string {
  return `inbox_chat:${chatId}:project_binding`;
}

function userActor(actor: string): string {
  const value = cleanString(actor).slice(0, 80);
  if (!isUserApprover(value)) throw new ProjectBindingSuggestionError(403, "只有用户本人能回应绑定提示");
  return value;
}
