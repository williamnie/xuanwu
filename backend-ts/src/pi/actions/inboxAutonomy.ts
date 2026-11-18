/**
 * TD-3 第 5 节：Inbox 来源动作的放权判定。
 *
 * `decideInboxAutonomy(action, context)` 是纯函数，按 5.1 的 8 行（加上默认自动建 triage issue 一行）从上到下判定、命中即停；
 * `evaluateInboxAutonomy(db, …)` 从数据库组装上下文（类别、匹配规则、今日自动执行数、设置），
 * 第一次遇到某类别时建一行会话级 `ask` 计数行，并把每次判定写进 `pi_action_events`（第 10 节）。
 *
 * 判定的输入里没有任何来自 payload 的授权字段（5.3）：来源与会话从提案的 `source_item_ids`
 * （引擎写入的 `inbox_chat:<id>`）查会话表得到，发送方从被覆盖的原消息查得到；payload 只用于
 * 敏感词扫描与 issue 的 triage 状态检查，这两项只会让结果更严格。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getInboxChat, type InboxChatRecord } from "../../db/repositories/inbox/inboxChats.ts";
import { latestCounterpartSenderKey } from "../../db/repositories/inbox/inboxEvents.ts";
import { findInboxPerson } from "../../db/repositories/inbox/inboxPeople.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import type { ActionProposalRecord } from "../../db/repositories/pi/actionProposals.ts";
import type { ActionProposalAction } from "../../db/repositories/pi/actionProposalValidation.ts";
import {
  ensureAutonomyRule, matchingAutonomyRules, type AutonomyRuleRecord, type AutonomyScopeKind
} from "../../db/repositories/pi/autonomyRules.ts";
import { isSensitiveText } from "../inbox/triageApply.ts";
import { cleanString } from "../../util/values.ts";
import { readInboxAutonomySettings, zonedDayStart, type InboxAutonomySettings } from "./inboxAutonomySettings.ts";
import { inboxAutonomyActionType, skillRunLimits } from "./inboxAutonomySkill.ts";
import { isOnDuty, readUserSchedule } from "../contact/userSchedule.ts";

/** 第 1 节：第一版可放开的动作。其他一律 `action_locked_to_ask`。 */
export const INBOX_AUTONOMY_RELEASABLE_ACTIONS = ["reminder.create", "issue.create"] as const;
/** 第 9 节：锁定为问的动作（说明用；判定按白名单，不在可放开列表里的都锁定）。改动需要修改代码和 TD-3。 */
export const INBOX_AUTONOMY_LOCKED_ACTIONS = ["message.reply_send", "message.reply_draft", "calendar.create", "calendar.update", "issue.enqueue"] as const;
/** TD-6 4.3 值守模式下"下班改为问"的列表：第一版为空（代回复本来就锁定为问），下班照常自动执行已放开的类别。 */
export const INBOX_AUTONOMY_OFF_DUTY_ASK_ACTIONS: readonly string[] = [];

/** 第 9 节：在分拣的敏感词（沿用朱雀 SENSITIVE）之上补充的词。 */
const EXTRA_SENSITIVE = /合同|报价|发票|离职|薪资|工资|裁员/i;

export function isInboxAutonomySensitive(...texts: (string | undefined)[]): boolean {
  return isSensitiveText(...texts) || texts.some((text) => text !== undefined && EXTRA_SENSITIVE.test(text));
}

export function isReleasableInboxAction(actionType: string): boolean {
  // ADR-XW-0101：按技能办的每个技能单独一类（skill.run:<技能名>），都可以放开。
  return (INBOX_AUTONOMY_RELEASABLE_ACTIONS as readonly string[]).includes(actionType) || /^skill\.run:[a-z0-9-]+$/.test(actionType);
}

export type InboxAutonomyResult = "ask" | "auto" | "deny";
export type InboxAutonomyReason =
  | "autonomy_disabled" | "action_locked_to_ask" | "sensitive_or_high_risk" | "off_duty" | "daily_cap_reached"
  | "rule_deny" | "rule_auto" | "rule_ask" | "default_auto";

export type InboxAutonomyAction = {
  action_type: string;
  risk: string;
  /** 用于敏感词扫描的文本（标题、正文、草稿、提案摘要等） */
  texts: string[];
  /** issue.create 只有 triage 状态可放开 */
  issue_status?: string;
  /** issue.create：分拣认出了项目且不需要确认项目。只用于默认自动建（只会让结果更严格） */
  project_ready?: boolean;
};

export type InboxAutonomyRuleSet = {
  chat: AutonomyRuleRecord | null;
  person: AutonomyRuleRecord | null;
  source: AutonomyRuleRecord | null;
};

export type InboxAutonomyContext = {
  settings: Pick<InboxAutonomySettings, "enabled" | "daily_cap"> & Partial<Pick<InboxAutonomySettings, "default_auto_triage_issue">>;
  rules: InboxAutonomyRuleSet;
  /** 今日（按设置时区）已自动执行的次数 */
  auto_runs_today: number;
  /** TD-6 值守模式：下班。第一版没有值守模式时由调用方传 false */
  off_duty?: boolean;
  off_duty_ask_actions?: readonly string[];
};

export type InboxAutonomyDecision = {
  result: InboxAutonomyResult;
  reason: InboxAutonomyReason;
  /** 决定结果的规则（rule_deny / rule_auto / rule_ask 时）；0 表示没有 */
  rule_id: number;
  matched_rule_ids: number[];
};

/** 5.1：从上到下，命中即停。 */
export function decideInboxAutonomy(action: InboxAutonomyAction, context: InboxAutonomyContext): InboxAutonomyDecision {
  const ordered = [context.rules.chat, context.rules.person, context.rules.source].filter((rule): rule is AutonomyRuleRecord => rule !== null);
  const matched = ordered.map((rule) => rule.id);
  const stop = (result: InboxAutonomyResult, reason: InboxAutonomyReason, ruleId = 0): InboxAutonomyDecision =>
    ({ result, reason, rule_id: ruleId, matched_rule_ids: matched });
  // 1. 总开关
  if (!context.settings.enabled) return stop("ask", "autonomy_disabled");
  // 2. 不在可放开列表（含 issue.create 非 triage 状态）
  if (!isReleasableInboxAction(action.action_type) ||
    (action.action_type === "issue.create" && cleanString(action.issue_status || "triage") !== "triage")) {
    return stop("ask", "action_locked_to_ask");
  }
  // 3. 高风险或敏感
  if (cleanString(action.risk).toLowerCase() === "high" || isInboxAutonomySensitive(...action.texts)) {
    return stop("ask", "sensitive_or_high_risk");
  }
  // 4. 值守模式：下班
  if (context.off_duty === true && (context.off_duty_ask_actions ?? INBOX_AUTONOMY_OFF_DUTY_ASK_ACTIONS).includes(action.action_type)) {
    return stop("ask", "off_duty");
  }
  // 5. 今日自动上限
  if (context.settings.daily_cap !== null && context.auto_runs_today >= context.settings.daily_cap) return stop("ask", "daily_cap_reached");
  // 6. 任一级 deny
  const deny = ordered.find((rule) => rule.mode === "deny");
  if (deny) return stop("deny", "rule_deny", deny.id);
  // 7. 最具体的、有显式 mode 的规则为 auto（会话 > 人 > 来源）；系统自动建的计数行（updated_by 为空）不算显式
  const explicit = ordered.find((rule) => rule.updated_by !== "");
  if (explicit?.mode === "auto") return stop("auto", "rule_auto", explicit.id);
  // 8. 默认自动建 triage issue（personal-agent-experience 4.2 第 4 步："默认只起草、建待办和 issue"）：
  //    没有用户显式规则、认出了项目时，建一个不入队的 triage issue，由用户在待我处理里点"开始"才排队。
  if (!explicit && action.action_type === "issue.create" && action.project_ready === true && context.settings.default_auto_triage_issue === true) {
    return stop("auto", "default_auto", context.rules.chat?.id ?? 0);
  }
  // 9. 其余
  return stop("ask", "rule_ask", explicit?.id ?? 0);
}

// ---- 数据库侧 ----

export type InboxAutonomyCategory = {
  action_type: string;
  source: string;
  chat_id: number;
  chat_label: string;
  person_key: string;
  person_label: string;
  event_ids: number[];
};

export const INBOX_AUTONOMY_DECISION_EVENT = "inbox.autonomy_decision";
export const INBOX_AUTONOMY_AUTO_EXECUTED_EVENT = "inbox.autonomy_auto_executed";

/** 提案是否为 Inbox 来源：只看 `pi_action_proposals.origin` 列，不看 payload。 */
export function isInboxProposal(proposal: Pick<ActionProposalRecord, "origin"> | null | undefined): boolean {
  return proposal?.origin === "inbox";
}

/** 从提案的引擎字段推出类别。会话找不到时返回 null（判定方按问用户处理）。 */
export function inboxAutonomyCategory(
  db: RunnerDatabase, proposal: ActionProposalRecord, action: Pick<ActionProposalAction, "type" | "evidence_refs"> & { payload?: Record<string, unknown> }
): InboxAutonomyCategory | null {
  const chat = proposalChat(db, proposal);
  if (!chat) return null;
  const eventIds = [...new Set([...action.evidence_refs, ...proposal.evidence_refs].map(externalEventId).filter((id) => id > 0))];
  const personKey = actionPersonKey(db, chat, eventIds);
  const person = personKey ? findInboxPerson(db, chat.source, personKey) : null;
  return {
    action_type: inboxAutonomyActionType({ type: action.type, payload: action.payload ?? {} }),
    source: chat.source,
    chat_id: chat.id,
    chat_label: chat.label || chat.chat_key,
    person_key: personKey,
    person_label: person?.display_name || personKey,
    event_ids: eventIds
  };
}

export function proposalChat(db: RunnerDatabase, proposal: Pick<ActionProposalRecord, "source_item_ids">): InboxChatRecord | null {
  for (const item of proposal.source_item_ids) {
    const match = /^inbox_chat:(\d+)$/.exec(item.trim());
    if (!match) continue;
    const chat = getInboxChat(db, Number(match[1]));
    if (chat) return chat;
  }
  return null;
}

/** 规则的给人看的对象名，例如"张三（单聊）"、"项目群"、"钉钉（整个来源）"。 */
export function categoryLabel(category: InboxAutonomyCategory, scopeKind: AutonomyScopeKind): string {
  if (scopeKind === "chat") return category.chat_label;
  if (scopeKind === "person") return category.person_label || category.person_key;
  return category.source;
}

export function categoryScopeKey(category: InboxAutonomyCategory, scopeKind: AutonomyScopeKind): string {
  if (scopeKind === "chat") return String(category.chat_id);
  if (scopeKind === "person") return category.person_key;
  return "";
}

/** 确保会话级计数行存在并返回它（第 4 节）。 */
export function ensureChatAutonomyRule(db: RunnerDatabase, category: InboxAutonomyCategory, now = new Date()): AutonomyRuleRecord {
  return ensureAutonomyRule(db, {
    action_type: category.action_type, source: category.source, scope_kind: "chat", scope_key: String(category.chat_id)
  }, category.chat_label, now);
}

export function inboxAutonomyRules(db: RunnerDatabase, category: InboxAutonomyCategory): InboxAutonomyRuleSet {
  return matchingAutonomyRules(db, {
    action_type: category.action_type, source: category.source, chat_id: category.chat_id, person_key: category.person_key
  });
}

export function countInboxAutoRunsToday(db: RunnerDatabase, timeZone: string, now = new Date()): number {
  const start = zonedDayStart(now, timeZone).toISOString();
  return db.sqlite.query<{ n: number }, [string, string]>(
    "select count(*) as n from pi_action_events where event_type=? and created_at>=?"
  ).get(INBOX_AUTONOMY_AUTO_EXECUTED_EVENT, start)?.n ?? 0;
}

export type InboxAutonomyEvaluation = {
  decision: InboxAutonomyDecision;
  category: InboxAutonomyCategory | null;
};

export type InboxAutonomyEvaluationOptions = {
  now?: Date;
  /** TD-6 值守模式；省略时按用户作息判定 */
  offDuty?: boolean;
  offDutyAskActions?: readonly string[];
  /** 审计主体，默认 `proposal:<id>` */
  subject?: string;
};

/** 在 Inbox 提案执行时调用：组装上下文、判定并写审计。 */
export function evaluateInboxAutonomy(
  db: RunnerDatabase, proposal: ActionProposalRecord, action: ActionProposalAction, options: InboxAutonomyEvaluationOptions = {}
): InboxAutonomyEvaluation {
  const now = options.now ?? new Date();
  const settings = readInboxAutonomySettings(db);
  const category = inboxAutonomyCategory(db, proposal, action);
  if (category) ensureChatAutonomyRule(db, category, now);
  const rules = category ? inboxAutonomyRules(db, category) : { chat: null, person: null, source: null };
  const actionType = inboxAutonomyActionType(action), skillLimits = skillRunLimits(db, action, settings.time_zone, now);
  const decided = decideInboxAutonomy({
    action_type: actionType,
    risk: action.risk,
    texts: autonomyTexts(proposal, action),
    issue_status: action.type === "issue.create" ? cleanString(action.payload.status) || "triage" : undefined,
    project_ready: action.type === "issue.create" && cleanString(action.payload.project_id) !== "" && action.payload.project_confirmation_required !== true
  }, {
    settings: skillLimits.capReached ? { ...settings, daily_cap: 0 } : settings, rules, auto_runs_today: countInboxAutoRunsToday(db, settings.time_zone, now),
    off_duty: options.offDuty ?? !isOnDuty(readUserSchedule(db), now), off_duty_ask_actions: skillLimits.offDutyOnly ? [...(options.offDutyAskActions ?? INBOX_AUTONOMY_OFF_DUTY_ASK_ACTIONS), actionType] : options.offDutyAskActions
  });
  // 找不到会话时无法确定类别：不管规则怎么写，都问用户。
  const decision: InboxAutonomyDecision = category || decided.result !== "auto" ? decided : { ...decided, result: "ask", reason: "rule_ask", rule_id: 0 };
  createPiActionEvent(db, {
    action_id: options.subject ?? `proposal:${proposal.id}`,
    actor: "inbox_autonomy",
    event_type: INBOX_AUTONOMY_DECISION_EVENT,
    decision: decision.result,
    reason: decision.reason,
    payload_json: JSON.stringify({
      schema_version: "xw.inbox-autonomy.v1",
      proposal_id: proposal.id,
      proposal_action_id: action.id,
      category: category ? {
        action_type: category.action_type, source: category.source, chat_id: category.chat_id, person_key: category.person_key, origin: "external"
      } : null,
      rule_id: decision.rule_id,
      matched_rule_ids: decision.matched_rule_ids
    }),
    result_json: JSON.stringify({ result: decision.result, reason: decision.reason })
  });
  return { decision, category };
}

/** TD-3 第 8 节最后一条：分拣上下文里"本会话已放开哪些动作"直接从规则表读，不经过记忆检索。 */
export function autoReleasedInboxActions(db: RunnerDatabase, chat: InboxChatRecord): string[] {
  const settings = readInboxAutonomySettings(db);
  if (!settings.enabled) return [];
  const personKey = chat.chat_type === "direct" ? latestCounterpartSenderKey(db, chat.id) : "";
  return INBOX_AUTONOMY_RELEASABLE_ACTIONS.filter((actionType) => {
    const rules = matchingAutonomyRules(db, { action_type: actionType, source: chat.source, chat_id: chat.id, person_key: personKey });
    const ordered = [rules.chat, rules.person, rules.source].filter((rule): rule is AutonomyRuleRecord => rule !== null);
    if (ordered.some((rule) => rule.mode === "deny")) return false;
    return ordered.find((rule) => rule.updated_by !== "")?.mode === "auto";
  });
}

function autonomyTexts(proposal: ActionProposalRecord, action: ActionProposalAction): string[] {
  const payload = action.payload;
  return [
    proposal.summary, action.summary, action.rationale,
    ...["title", "summary", "body", "description", "draft", "content", "text", "purpose"].map((key) => cleanString(payload[key]))
  ].filter(Boolean);
}

/** 动作的发送方：被覆盖的原消息里最新的他人发送方；单聊找不到时取对方。 */
function actionPersonKey(db: RunnerDatabase, chat: InboxChatRecord, eventIds: number[]): string {
  for (const id of [...eventIds].sort((a, b) => b - a)) {
    const row = db.sqlite.query<{ sender_key: string; is_self: number; inbox_chat_id: number }, [number]>(
      "select sender_key, is_self, inbox_chat_id from external_events where id=?"
    ).get(id);
    if (row && row.inbox_chat_id === chat.id && row.is_self === 0 && cleanString(row.sender_key)) return cleanString(row.sender_key);
  }
  return chat.chat_type === "direct" ? latestCounterpartSenderKey(db, chat.id) : "";
}

function externalEventId(ref: string): number {
  const match = /^external_event:(\d+)$/.exec(cleanString(ref));
  return match ? Number(match[1]) : 0;
}
