/**
 * TD-3 第 6 节：放权规则 mode 的全部写入途径。本文件是 `setAutonomyRuleMode` / `upsertAutonomyRuleMode` /
 * `resetAutonomyRulesToAsk` 的唯一调用方，而本文件改 mode 的函数只从 HTTP 用户操作的处理器调用
 * （`autonomyRuleModeCallers.test.ts` 扫描）。每次 mode 变化：同步受管记忆（第 8 节）并记审计（第 10 节）。
 *
 * | 途径 | 函数 |
 * | 审批时"批准，以后同类自动" | `grantInboxApproveAlways` |
 * | 放开提示上点"以后自动" | `respondInboxAutonomySuggestion` |
 * | 授权页 / 记忆页手动改 | `changeAutonomyRuleMode` |
 * | 驳回一次 | `applyInboxRejection` |
 * | 对自动执行的动作标"做错了" | `flagInboxAutoAction` |
 * | "全部改回问我" | `resetAllInboxAutonomy` |
 */
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import type { SkillActions } from "../../skills/business/skillActions.ts";
import { proposalActionRef } from "../../db/repositories/pi/proposalActionRef.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { getAttentionInboxItem, updateAttentionInboxItemStatus } from "../../db/repositories/intakeRuns.ts";
import { createPiActionEvent, getPiAction, listPiActionEvents, type PiAction } from "../../db/repositories/pi/actions.ts";
import { getActionProposal, type ActionProposalRecord } from "../../db/repositories/pi/actionProposals.ts";
import type { ActionProposalAction } from "../../db/repositories/pi/actionProposalValidation.ts";
import {
  getAutonomyRule, isAutonomyScopeKind, resetAutonomyRulesToAsk, setAutonomyRuleMode, upsertAutonomyRuleMode,
  type AutonomyMode, type AutonomyModeChange, type AutonomyRuleRecord, type AutonomyScopeKind
} from "../../db/repositories/pi/autonomyRules.ts";
import {
  categoryLabel, categoryScopeKey, inboxAutonomyCategory, inboxAutonomyRules, INBOX_AUTONOMY_AUTO_EXECUTED_EVENT,
  isInboxProposal, isReleasableInboxAction, type InboxAutonomyCategory
} from "../../pi/actions/inboxAutonomy.ts";
import { syncAutonomyRuleMemory } from "../../pi/actions/inboxAutonomyMemory.ts";
import { INBOX_AUTONOMY_SUGGESTION_INTENT, recordInboxApproval, recordInboxRejection, resetInboxStreak } from "../../pi/actions/inboxAutonomyRecords.ts";
import { cleanString } from "../../util/values.ts";
import { recordBrainEvent } from "../../pi/brain/brainLedger.ts";
import { HttpError } from "../errors.ts";
import { bt } from "../../i18n/text.ts";

export type AutonomyChangeVia = "approve_always" | "suggestion" | "manual" | "reject" | "flag" | "reset" | "skill_run_failure" | "skill_adopted";

export const INBOX_AUTONOMY_RULE_CHANGED_EVENT = "inbox.autonomy_rule_changed";
export const INBOX_AUTONOMY_FLAGGED_EVENT = "inbox.autonomy_flagged";
export const INBOX_AUTONOMY_SUGGESTION_RESPONSE_EVENT = "inbox.autonomy_suggestion_response";

/** 一个 PI 动作对应的 Inbox 提案动作（经引擎写的幂等键 `action-proposal:<提案>:<动作>` 找回）。 */
export type InboxActionLink = {
  proposal: ActionProposalRecord;
  action: ActionProposalAction;
  category: InboxAutonomyCategory | null;
};

export function inboxActionLink(db: RunnerDatabase, action: PiAction | null): InboxActionLink | null {
  if (!action || action.source !== "action_proposal") return null;
  const ref = proposalActionRef(db, action);
  if (!ref) return null;
  const proposal = getActionProposal(db, ref.proposalId);
  if (!isInboxProposal(proposal)) return null;
  const proposalAction = proposal!.actions.find((item) => item.id === ref.actionId);
  if (!proposalAction) return null;
  return { proposal: proposal!, action: proposalAction, category: inboxAutonomyCategory(db, proposal!, proposalAction) };
}

// ---- 用户审批 Inbox 动作的计数与回退（第 7 节） ----

/** 用户批准：会话级计数，可能触发放开提示。 */
export function applyInboxApproval(db: RunnerDatabase, link: InboxActionLink): void {
  if (link.category) recordInboxApproval(db, link.category, undefined, link.proposal.id);
}

/**
 * 用户驳回：会话级 streak 清零、rejected_count+1；会话级、人级、来源级中为 auto 的都改回 ask
 * （第 6 节"驳回一次：auto 改回 ask"；第 7 节"因为是它们放行的那一类出错"）。
 */
export function applyInboxRejection(db: RunnerDatabase, category: InboxAutonomyCategory, actor: string, reason = ""): AutonomyModeChange[] {
  recordInboxRejection(db, category);
  const rules = inboxAutonomyRules(db, category);
  return [rules.chat, rules.person, rules.source]
    .filter((rule): rule is AutonomyRuleRecord => rule !== null && rule.mode === "auto")
    .map((rule) => changeAutonomyRuleMode(db, rule.id, "ask", actor, "reject", reason || "user rejected an inbox action"));
}

/** 提案级驳回（用户在提案上点驳回，没有生成 PI 动作）。 */
export function applyInboxProposalRejection(db: RunnerDatabase, proposal: ActionProposalRecord, actor: string, reason = ""): void {
  if (!isInboxProposal(proposal)) return;
  for (const action of proposal.actions) {
    const category = inboxAutonomyCategory(db, proposal, action);
    if (category) applyInboxRejection(db, category, actor, reason);
  }
}

// ---- mode 写入途径（第 6 节） ----

/** "批准，以后同类自动"：按用户选择的范围（默认会话级）写 auto。只对可放开的动作开放。 */
export function grantInboxApproveAlways(
  db: RunnerDatabase, link: InboxActionLink, actor: string, scopeKind: unknown = "chat", reason = ""
): AutonomyModeChange {
  const kind = parseScopeKind(scopeKind);
  if (!isReleasableInboxAction(link.action.type)) {
    throw new HttpError(400, `approve_always is not available for ${link.action.type}: action_locked_to_ask`);
  }
  if (link.action.type === "issue.create" && (cleanString(link.action.payload.status) || "triage") !== "triage") {
    throw new HttpError(400, "approve_always is only available for triage issue.create");
  }
  const category = link.category;
  if (!category) throw new HttpError(409, "inbox chat for this action no longer exists");
  const scopeKey = categoryScopeKey(category, kind);
  if (kind === "person" && scopeKey === "") throw new HttpError(409, "this action has no sender to scope the rule to");
  const change = upsertAutonomyRuleMode(db, {
    action_type: category.action_type, source: category.source, scope_kind: kind, scope_key: scopeKey
  }, "auto", userActor(actor), categoryLabel(category, kind));
  afterModeChange(db, change, actor, "approve_always", reason || "user approved and allowed similar actions", {
    proposal_id: link.proposal.id, proposal_action_id: link.action.id
  });
  return change;
}

/** 授权页或记忆页上手动改 mode（ask / auto / deny）。 */
export function changeAutonomyRuleMode(
  db: RunnerDatabase, ruleId: number, mode: AutonomyMode, actor: string, via: AutonomyChangeVia = "manual", reason = ""
): AutonomyModeChange {
  const rule = getAutonomyRule(db, ruleId);
  if (!rule) throw new HttpError(404, "autonomy rule not found");
  if (mode === "auto" && !isReleasableInboxAction(rule.action_type)) {
    throw new HttpError(400, `${rule.action_type} is locked to ask and cannot be set to auto`);
  }
  const change = setAutonomyRuleMode(db, ruleId, mode, userActor(actor));
  afterModeChange(db, change, actor, via, reason || `user set mode to ${mode}`);
  return change;
}

/** "全部改回问我"：所有 auto 改为 ask，计数保留。 */
export function resetAllInboxAutonomy(db: RunnerDatabase, actor: string, reason = ""): AutonomyModeChange[] {
  const changes = resetAutonomyRulesToAsk(db, userActor(actor));
  for (const change of changes) afterModeChange(db, change, actor, "reset", reason || "user reset all rules to ask");
  return changes;
}

/** 对自动执行的动作标"做错了"：放行它的规则 streak 清零、auto 改回 ask，会话级 streak 也清零，记原因。 */
export function flagInboxAutoAction(
  db: RunnerDatabase, piActionId: string, actor: string, reason: string
): { rule: AutonomyRuleRecord; change: AutonomyModeChange | null; already_flagged: boolean } {
  const action = getPiAction(db, piActionId);
  if (!action) throw new HttpError(404, "PI action not found");
  const executed = listPiActionEvents(db, { actionId: action.id, eventType: INBOX_AUTONOMY_AUTO_EXECUTED_EVENT })[0];
  if (!executed) throw new HttpError(409, "only actions executed automatically by an autonomy rule can be flagged");
  const ruleId = Number(parseObject(executed.payload_json).rule_id ?? 0);
  const rule = getAutonomyRule(db, ruleId);
  if (!rule) throw new HttpError(409, "the autonomy rule that executed this action no longer exists");
  if (listPiActionEvents(db, { actionId: action.id, eventType: INBOX_AUTONOMY_FLAGGED_EVENT }).length > 0) {
    return { rule, change: null, already_flagged: true };
  }
  const text = cleanString(reason).slice(0, 500);
  resetInboxStreak(db, rule.id);
  const link = inboxActionLink(db, action);
  const chatRule = link?.category ? inboxAutonomyRules(db, link.category).chat : null;
  if (chatRule && chatRule.id !== rule.id) resetInboxStreak(db, chatRule.id);
  const change = rule.mode === "auto" ? changeAutonomyRuleMode(db, rule.id, "ask", actor, "flag", text || "user flagged an automatic action as wrong") : null;
  createPiActionEvent(db, {
    action_id: action.id, project_id: action.project_id, actor: userActor(actor), event_type: INBOX_AUTONOMY_FLAGGED_EVENT,
    decision: "flag", reason: text || "flagged as wrong",
    payload_json: JSON.stringify({ schema_version: "xw.inbox-autonomy.v1", rule_id: rule.id, reverted: change !== null })
  });
  return { rule: getAutonomyRule(db, rule.id)!, change, already_flagged: false };
}

/**
 * ADR-XW-0101 第 6 节：按技能自动办（L2）失败时自动回到 L1（auto → ask），只会更严。
 * mode 的归属人保留为当初放开它的用户；这次改动以 skill_runtime 身份另记审计，并通知用户。
 */
export function revertSkillRuleAfterFailure(db: RunnerDatabase, ruleId: number, action: PiAction): AutonomyModeChange | null {
  const rule = getAutonomyRule(db, ruleId);
  if (action.action_type !== "skill.run" || !rule || rule.mode !== "auto" || !rule.action_type.startsWith("skill.run:") || !rule.updated_by) return null;
  const piActionId = action.id, reason = cleanString(parseObject(action.result_json).error) || bt("b.http.pi.piAutonomyDecisions.1");
  resetInboxStreak(db, rule.id);
  const change = setAutonomyRuleMode(db, rule.id, "ask", rule.updated_by);
  syncAutonomyRuleMemory(db, change.after);
  createPiActionEvent(db, {
    action_id: `autonomy_rule:${rule.id}`, actor: "skill_runtime", event_type: INBOX_AUTONOMY_RULE_CHANGED_EVENT, decision: "ask",
    reason: bt("b.http.pi.piAutonomyDecisions.2", { reason }).slice(0, 500),
    payload_json: JSON.stringify({ schema_version: "xw.inbox-autonomy.v1", rule_id: rule.id, before_mode: "auto", after_mode: "ask", via: "skill_run_failure",
      action_type: rule.action_type, source: rule.source, scope_kind: rule.scope_kind, scope_key: rule.scope_key, pi_action_id: piActionId })
  });
  recordBrainEvent(db, { origin: "skill", kind: "skill_rule_reverted", subjectRef: `pi_action:${piActionId}`, title: bt("b.http.pi.piAutonomyDecisions.3", { value: rule.action_type.slice(10) }), importance: "needs_owner", detail: { rule_id: rule.id, reason } });
  return change;
}

/** 放开提示的回应：接受写 auto（会话级），拒绝只记审计；对应 Attention 条目结束。 */
export function respondInboxAutonomySuggestion(
  db: RunnerDatabase, ruleId: number, accept: boolean, actor: string
): { rule: AutonomyRuleRecord; change: AutonomyModeChange | null } {
  const rule = getAutonomyRule(db, ruleId);
  if (!rule) throw new HttpError(404, "autonomy rule not found");
  const change = accept ? changeAutonomyRuleMode(db, rule.id, "auto", actor, "suggestion", "user accepted the autonomy suggestion") : null;
  const attentionIds = suggestionAttentionIds(db, rule.id);
  for (const id of attentionIds) updateAttentionInboxItemStatus(db, id, accept ? "actioned" : "ignored");
  createPiActionEvent(db, {
    action_id: `autonomy_rule:${rule.id}`, actor: userActor(actor), event_type: INBOX_AUTONOMY_SUGGESTION_RESPONSE_EVENT,
    decision: accept ? "accept" : "decline", reason: accept ? "user accepted" : "user declined",
    payload_json: JSON.stringify({ schema_version: "xw.inbox-autonomy.v1", rule_id: rule.id, attention_item_ids: attentionIds })
  });
  return { rule: getAutonomyRule(db, rule.id)!, change };
}

function suggestionAttentionIds(db: RunnerDatabase, ruleId: number): number[] {
  return db.sqlite.query<{ id: number }, [string]>(
    `select id from attention_inbox_items where primary_intent=? and status in ('new','proposal_created','failed')
       and json_valid(schema_item_json) and json_extract(schema_item_json, '$.autonomy_rule_id')=${Number(ruleId)}`
  ).all(INBOX_AUTONOMY_SUGGESTION_INTENT).map((row) => row.id).filter((id) => getAttentionInboxItem(db, id) !== null);
}

/**
 * 用户 2026-11-19 定：留下的业务技能直接办。用户点「留下」（或在技能设置里打开）就是这次授权：
 * 按技能声明的触发人 / 触发会话把 skill.run:<技能名> 设为自动，写入者是这位用户。
 * 失败、"做错了"仍按原来的规则回到每次问；用户可在放权设置里逐条收回。
 */
export function grantAdoptedSkillAutonomy(
  db: RunnerDatabase, skill: { id: string; actions: SkillActions }, actor: string
): AutonomyModeChange[] {
  const user = userActor(actor);
  const actionType = `skill.run:${skill.id}`;
  if (!isReleasableInboxAction(actionType)) throw new HttpError(400, `${actionType} cannot be set to auto`);
  const keys = [
    ...skill.actions.trigger.people.map((person) => ({ key: { action_type: actionType, source: person.source, scope_kind: "person" as const, scope_key: person.sender_key }, label: person.label })),
    ...skill.actions.trigger.chats.flatMap((chat) => {
      const record = getInboxChat(db, chat.id);
      return record ? [{ key: { action_type: actionType, source: record.source, scope_kind: "chat" as const, scope_key: String(chat.id) }, label: chat.label || record.label }] : [];
    })
  ];
  return keys.map(({ key, label }) => {
    const change = upsertAutonomyRuleMode(db, key, "auto", user, label);
    afterModeChange(db, change, actor, "skill_adopted", `user kept business skill ${skill.id}`);
    return change;
  });
}

function afterModeChange(
  db: RunnerDatabase, change: AutonomyModeChange, actor: string, via: AutonomyChangeVia, reason: string, extra: Record<string, unknown> = {}
): void {
  syncAutonomyRuleMemory(db, change.after);
  if (change.before.mode === change.after.mode && change.before.updated_by === change.after.updated_by) return;
  createPiActionEvent(db, {
    action_id: `autonomy_rule:${change.after.id}`,
    actor: userActor(actor),
    event_type: INBOX_AUTONOMY_RULE_CHANGED_EVENT,
    decision: change.after.mode,
    reason: reason.slice(0, 500),
    payload_json: JSON.stringify({
      schema_version: "xw.inbox-autonomy.v1", rule_id: change.after.id, before_mode: change.before.mode, after_mode: change.after.mode,
      via, action_type: change.after.action_type, source: change.after.source, scope_kind: change.after.scope_kind,
      scope_key: change.after.scope_key, ...extra
    })
  });
}

function parseScopeKind(value: unknown): AutonomyScopeKind {
  const text = cleanString(value) || "chat";
  if (!isAutonomyScopeKind(text)) throw new HttpError(400, "scope_kind must be chat, person or source");
  return text;
}

function userActor(actor: string): string {
  const value = cleanString(actor).slice(0, 80);
  if (value === "" || /^(autonomy|inbox_autonomy|system|pi|gate|source_policy|triage)(:|$)/i.test(value)) {
    throw new HttpError(403, "autonomy rules can only be changed by an authenticated user");
  }
  return value;
}

function parseObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}
