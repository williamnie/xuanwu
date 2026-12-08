import { readSelfStartCalibration } from "./inboxSelfStartCalibration.ts";
/**
 * TD-3 第 7 节计数与第 6 节"连续批准达到阈值后的提示"。这些都是系统行为：只写计数字段、
 * `suggested_at` 与 Attention 条目，**不改 mode**（mode 只能由用户经 HTTP 处理器改）。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { createContextBundle } from "../../db/repositories/contextBundles.ts";
import { createAttentionInboxItem, createIntakeRun } from "../../db/repositories/intakeRuns.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import {
  markAutonomySuggested, recordAutonomyApproval, recordAutonomyAutoRun, recordAutonomyRejection, resetAutonomyStreak,
  type AutonomyRuleRecord
} from "../../db/repositories/pi/autonomyRules.ts";
import {
  ensureChatAutonomyRule, INBOX_AUTONOMY_AUTO_EXECUTED_EVENT, inboxAutonomyRules, isReleasableInboxAction, type InboxAutonomyCategory
} from "./inboxAutonomy.ts";
import { autonomyMemoryText } from "./inboxAutonomyMemory.ts";
import { AUTONOMY_SUGGEST_COOLDOWN_MS, readInboxAutonomySettings } from "./inboxAutonomySettings.ts";
import { bt } from "../../i18n/text.ts";

export const INBOX_AUTONOMY_SUGGESTION_INTENT = "inbox_autonomy_suggestion";
export const INBOX_AUTONOMY_SUGGESTION_SHOWN_EVENT = "inbox.autonomy_suggestion_shown";
export const INBOX_AUTONOMY_SKILL_ID = "inbox.autonomy.v1";

export type InboxApprovalCountResult = { rule: AutonomyRuleRecord; suggestion_attention_id: number };

/**
 * 用户批准一个 Inbox 动作：只累计到会话级（streak+1、approved_count+1），避免一次批准同时推高三级。
 * `message.reply_send` 等锁定动作也计数，但不提示放开。
 */
export function recordInboxApproval(db: RunnerDatabase, category: InboxAutonomyCategory, now = new Date(), approvingProposalId = ""): InboxApprovalCountResult {
  const chatRule = ensureChatAutonomyRule(db, category, now);
  const rule = recordAutonomyApproval(db, chatRule.id);
  return { rule, suggestion_attention_id: maybeSuggestInboxAutonomy(db, rule, category, now, approvingProposalId) };
}

/** 用户驳回：会话级 streak 清零、rejected_count+1。mode 的回退由调用方（HTTP 用户操作）负责。 */
export function recordInboxRejection(db: RunnerDatabase, category: InboxAutonomyCategory, now = new Date()): AutonomyRuleRecord {
  const chatRule = ensureChatAutonomyRule(db, category, now);
  return recordAutonomyRejection(db, chatRule.id);
}

/** 标"做错了"：streak 清零（不计入驳回次数）。 */
export function resetInboxStreak(db: RunnerDatabase, ruleId: number): AutonomyRuleRecord {
  return resetAutonomyStreak(db, ruleId);
}

/** 自动执行：放行它的那条规则 auto_runs+1，并记一条计入每日上限的事件。 */
export function recordInboxAutoRun(
  db: RunnerDatabase, input: { rule_id: number; pi_action_id: string; proposal_id: string; category: InboxAutonomyCategory }
): AutonomyRuleRecord {
  const rule = recordAutonomyAutoRun(db, input.rule_id);
  createPiActionEvent(db, {
    action_id: input.pi_action_id,
    actor: "inbox_autonomy",
    event_type: INBOX_AUTONOMY_AUTO_EXECUTED_EVENT,
    decision: "auto",
    reason: "rule_auto",
    payload_json: JSON.stringify({
      schema_version: "xw.inbox-autonomy.v1", rule_id: input.rule_id, proposal_id: input.proposal_id,
      action_type: input.category.action_type, source: input.category.source, chat_id: input.category.chat_id
    })
  });
  return rule;
}

/**
 * 第 6 节：会话级 streak 达到阈值（默认 5）时在 Attention 里提示一次"以后同类自动？"，同一规则 7 天内不重复。
 * 已经放开（或被禁止）的类别、锁定动作不提示。返回新建的 Attention 条目 id，未提示时为 0。
 */
export function maybeSuggestInboxAutonomy(
  db: RunnerDatabase, rule: AutonomyRuleRecord, category: InboxAutonomyCategory, now = new Date(), approvingProposalId = ""
): number {
  const settings = readInboxAutonomySettings(db);
  if (!settings.enabled || !isReleasableInboxAction(rule.action_type) || rule.scope_kind !== "chat") return 0;
  const threshold = rule.action_type === "issue.create" ? settings.suggest_streak
    : rule.action_type.startsWith("skill.run:") ? settings.skill_suggest_streak : 5;
  if (rule.streak < threshold) return 0;
  const calibration = readSelfStartCalibration(db, category.source, category.chat_id, category.action_type, threshold, approvingProposalId);
  if (calibration.scores.length >= threshold && !calibration.eligible) return 0;
  if (rule.suggested_at && now.getTime() - Date.parse(rule.suggested_at) < AUTONOMY_SUGGEST_COOLDOWN_MS) return 0;
  const rules = inboxAutonomyRules(db, category);
  const ordered = [rules.chat, rules.person, rules.source].filter((item): item is AutonomyRuleRecord => item !== null);
  if (ordered.some((item) => item.mode === "deny")) return 0;
  if (ordered.find((item) => item.updated_by !== "")?.mode === "auto") return 0;
  if (category.event_ids.length === 0) return 0;

  const bundle = createContextBundle(db, {
    source: category.source, created_by: "system", reason: "inbox_autonomy_suggestion", trigger: "continuous",
    event_refs: category.event_ids, window: { from: now.toISOString(), to: now.toISOString() },
    source_query: { autonomy_rule_id: rule.id }
  }, now);
  const run = createIntakeRun(db, {
    bundle_id: bundle.id, skill_id: INBOX_AUTONOMY_SKILL_ID, status: "succeeded",
    input_summary: { autonomy_rule_id: rule.id, streak: rule.streak }
  }, now);
  const preview = autonomyMemoryText({ ...rule, mode: "auto" });
  const item = createAttentionInboxItem(db, {
    source: category.source, bundle_id: bundle.id, intake_run_id: run.id,
    title: bt("b.pi.actions.inboxAutonomyRecords.1", { value: rule.label || category.chat_label }),
    summary: bt("b.pi.actions.inboxAutonomyRecords.2", { streak: rule.streak, preview }),
    primary_intent: INBOX_AUTONOMY_SUGGESTION_INTENT, suggested_actions: ["autonomy_accept", "autonomy_decline"], confidence: 1,
    evidence_refs: category.event_ids.map((id) => `external_event:${id}`),
    schema_item: { autonomy_rule_id: rule.id, action_type: rule.action_type, scope_kind: rule.scope_kind, streak: rule.streak }
  }, now);
  markAutonomySuggested(db, rule.id, now);
  createPiActionEvent(db, {
    action_id: `autonomy_rule:${rule.id}`,
    actor: "inbox_autonomy",
    event_type: INBOX_AUTONOMY_SUGGESTION_SHOWN_EVENT,
    decision: "suggest",
    reason: `streak ${rule.streak} >= ${threshold}`,
    payload_json: JSON.stringify({ schema_version: "xw.inbox-autonomy.v1", rule_id: rule.id, attention_item_id: item.id, streak: rule.streak })
  });
  return item.id;
}
