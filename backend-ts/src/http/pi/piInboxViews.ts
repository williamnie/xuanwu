/**
 * 消息页接口的视图映射（从 piInboxApi.ts 拆出）：会话、消息、结论、人、分拣运行。
 */
import type { JsonObject, PiInboxApiContext } from "./piInboxApi.ts";
import { dirname } from "node:path";
import type { RunnerDatabase } from "../../db/database.ts";
import type { EventBus } from "../../events/bus.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { getProject } from "../../db/repositories/projects.ts";
import { requestInboxTriageNow } from "../../db/repositories/inbox/inboxChatSchedule.ts";
import {
  getInboxChat, getInboxChatSummary, listInboxChatSummaries, setInboxChatProjectBinding, setInboxChatTier,
  type InboxChatRecord, type InboxChatSummary
} from "../../db/repositories/inbox/inboxChats.ts";
import { getInboxDecision, listInboxDecisions, type InboxDecisionRecord } from "../../db/repositories/inbox/inboxDecisions.ts";
import {
  latestCounterpartSenderKey, listInboxChatMessages, listInboxChatSenderKeys, reopenRecentInboxContextEvents,
  type InboxMessageRow
} from "../../db/repositories/inbox/inboxEvents.ts";
import {
  findInboxPerson, getInboxPerson, listInboxPeople, listInboxPeopleByKeys, setInboxPersonTier, type InboxPersonRecord
} from "../../db/repositories/inbox/inboxPeople.ts";
import { listInboxTriageRuns, type InboxTriageRunRecord } from "../../db/repositories/inbox/inboxTriageRuns.ts";
import {
  INBOX_CHAT_STATES, inboxTierOverride, type InboxChatState, type InboxTierOverride
} from "../../db/repositories/inbox/inboxTypes.ts";
import { redactAuditText } from "../../db/repositories/pi/auditRedaction.ts";
import { resolveInboxTier, type PluginDefaultTiers } from "../../pi/inbox/inboxTier.ts";
import { isSystemAccountChat } from "../../pi/inbox/systemAccounts.ts";
import { openChatItems } from "../../pi/inbox/replyClose.ts";
import { eventAttachmentViews } from "../../pi/inbox/attachments.ts";
import { autoTriageEnabled, setAutoTriageEnabled } from "../../pi/inbox/triageSettings.ts";
import { SEGMENT_MAX_MESSAGES } from "../../pi/inbox/inboxScheduler.ts";
import {
  appendTriageRule, chitchatRule, readTriageRules, saveTriageRules, TRIAGE_RULES_MAX_CHARS, TriageRulesTooLongError,
  type TriageRulesDocument
} from "../../pi/inbox/triageRules.ts";
import { cleanString } from "../../util/values.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import { registerPiInboxTriageDebugRoutes } from "./piInboxTriageDebugApi.ts";

export function chatView(context: PiInboxApiContext, chat: InboxChatSummary): JsonObject {
  const counterpart = chat.chat_type === "direct" ? latestCounterpartSenderKey(context.database, chat.id) : "";
  const person = counterpart ? findInboxPerson(context.database, chat.source, counterpart) : null;
  const resolved = resolveInboxTier({
    chatType: chat.chat_type, chatOverride: chat.tier_override, personOverride: person?.tier_override ?? "",
    systemAccount: isSystemAccountChat(chat.chat_type, chat.label, person?.display_name),
    pluginDefaults: context.inboxDefaultTiers?.(chat.source)
  });
  return {
    id: chat.id,
    source: chat.source,
    chat_key: chat.chat_key,
    thread_key: chat.thread_key,
    chat_type: chat.chat_type,
    label: chat.label,
    tier: { effective: resolved.tier, from: resolved.from, override: chat.tier_override },
    project_id: chat.project_id,
    project_binding: chat.project_binding,
    state: chat.state,
    manual_queued: Boolean(chat.manual_queued),
    pending_count: chat.pending_count,
    // 真正要你处理的事（待办、还没开始的工程活），列表角标只数这个（personal-agent-experience 10.3）
    open_items: openChatItems(context.database, chat.id).length,
    last_message: chat.last_message ? { ...chat.last_message, content: preview(chat.last_message.content) } : null,
    pending_since: chat.pending_since,
    last_event_at: chat.last_event_at,
    last_self_at: chat.last_self_at,
    due_at: chat.due_at,
    attempts: chat.attempts,
    last_error: redactAuditText(chat.last_error),
    created_at: chat.created_at,
    updated_at: chat.updated_at
  };
}

export function messageView(message: InboxMessageRow, decision: InboxDecisionRecord | undefined): JsonObject {
  return {
    id: message.id,
    sender_key: message.sender_key,
    actor: message.actor,
    is_self: message.is_self,
    origin: message.origin,
    inbox_status: message.inbox_status,
    occurred_at: message.occurred_at,
    content: message.content,
    decision: decision ? { id: decision.id, conclusion: decision.conclusion, reason: decision.reason, status: decision.status } : null
  };
}

export function decisionView(decision: InboxDecisionRecord): JsonObject {
  return {
    ...decision,
    links: {
      proposal: decision.proposal_id ? `/api/pi/action-proposals/${encodeURIComponent(decision.proposal_id)}` : null,
      attention_item: decision.attention_item_id > 0 ? `/api/pi/attention-inbox/items/${decision.attention_item_id}` : null,
      memories: decision.memory_ids.map((id) => `/api/pi/memory/${encodeURIComponent(id)}/history`),
      chitchat_rule: `/api/pi/inbox/decisions/${decision.id}/chitchat-rule`
    }
  };
}

export function personView(person: InboxPersonRecord): JsonObject {
  return { id: person.id, source: person.source, person_key: person.person_key, display_name: person.display_name, tier_override: person.tier_override, updated_at: person.updated_at };
}

export function runView(run: InboxTriageRunRecord): JsonObject {
  return {
    id: run.id, trigger: run.trigger, status: run.status, model: run.model, prompt_version: run.prompt_version,
    first_event_id: run.first_event_id, last_event_id: run.last_event_id, bundle_id: run.bundle_id,
    input_tokens: run.input_tokens, output_tokens: run.output_tokens, error: redactAuditText(run.error),
    created_at: run.created_at, updated_at: run.updated_at
  };
}

export function preview(content: string): string {
  return content.length > 200 ? `${content.slice(0, 200)}…` : content;
}
