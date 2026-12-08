import type { RunnerDatabase } from "../../db/database.ts";
import { matchingAutonomyRules } from "../../db/repositories/pi/autonomyRules.ts";
import { bt } from "../../i18n/text.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { actionFamily } from "../precedents/actionFamily.ts";
import { isInboxAutonomySensitive } from "./inboxAutonomy.ts";

export type SelfStartEstimate = { score: number; reason: string };
export type InboxSelfStart = SelfStartEstimate & {
  source: "rule" | "blend";
  rule_score: number;
  model_score?: number;
};

export function scoreInboxSelfStart(db: RunnerDatabase, input: {
  type: string; source: string; chatId: number; risk: string; texts: string[];
  precedentCount?: number; model?: SelfStartEstimate;
}): InboxSelfStart {
  const { chat } = matchingAutonomyRules(db, { action_type: input.type, source: input.source, chat_id: input.chatId, person_key: "" });
  const family = actionFamily(input.texts.join(" "));
  const priorCount = Math.max(chat?.streak ?? 0, input.precedentCount ?? 0);
  const highRisk = input.risk === "high" || family === "deploy_prod" || input.type === "message.reply_send"
    || isInboxAutonomySensitive(...input.texts);
  const safeScope = family === "deploy_dev" || /(?:\.read|\.list|\.lookup|\.status_lookup)$/.test(input.type);
  const ruleScore = highRisk ? 25 : Math.min(95, (safeScope ? 70 : 50) + Math.min(priorCount, 10) * 10);
  const reason = highRisk ? bt("b.pi.actions.inboxSelfStart.risk")
    : priorCount ? bt("b.pi.actions.inboxSelfStart.history", { count: priorCount })
    : safeScope ? bt("b.pi.actions.inboxSelfStart.scope") : bt("b.pi.actions.inboxSelfStart.noHistory");
  const model = input.model;
  if (highRisk || !model || !Number.isFinite(model.score) || model.score < 0 || model.score > 100 || !model.reason.trim()) {
    return { score: ruleScore, rule_score: ruleScore, reason, source: "rule" };
  }
  return { score: Math.round((ruleScore * 2 + model.score) / 3), rule_score: ruleScore, model_score: model.score,
    reason: redactSensitiveText(model.reason).trim().slice(0, 160), source: "blend" };
}

export function selfStartFromPayload(value: unknown): (SelfStartEstimate & { source: "model" | "rule" | "blend" }) | undefined {
  if (!value || typeof value !== "object") return;
  const record = value as { score?: unknown; reason?: unknown; source?: unknown };
  if (typeof record.score !== "number" || !Number.isFinite(record.score) || record.score < 0 || record.score > 100
    || typeof record.reason !== "string" || !record.reason.trim()
    || (record.source !== "model" && record.source !== "rule" && record.source !== "blend")) return;
  return { score: record.score, reason: record.reason, source: record.source };
}
