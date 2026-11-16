import type { RunnerDatabase } from "../../db/database.ts";
import { createContextBundle } from "../../db/repositories/contextBundles.ts";
import { createAttentionInboxItem, createIntakeRun } from "../../db/repositories/intakeRuns.ts";
import { ruleScopeLabel, type RuleEvidence } from "./ruleLearnSources.ts";
export const RULE_SUGGESTION_INTENT = "rule_suggestion";
export type RuleSuggestion = { text: string; scope: string; scope_id: string; evidence: RuleEvidence[]; normalized: string };
export function normalizeRuleText(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]/gu, "");
}
/** Cross-scope cooldown is intentional: a rejected sentence must not return under a different scope. */
export function createRuleSuggestion(db: RunnerDatabase, rule: RuleSuggestion, now: Date): boolean {
  return db.transaction(() => {
    const previous = db.sqlite.query<{ status: string; updated_at: string }, [string, string]>(`select status,updated_at
      from attention_inbox_items where primary_intent=? and json_valid(schema_item_json)
      and json_extract(schema_item_json,'$.normalized')=?`).all(RULE_SUGGESTION_INTENT, rule.normalized);
    if (previous.some(row => row.status !== "ignored" || +now - Date.parse(row.updated_at) < 7 * 86400000)) return false;
    const bundle = createContextBundle(db, { source: "memory", created_by: "system", reason: RULE_SUGGESTION_INTENT,
      trigger: "schedule", event_refs: [], evidence_refs: rule.evidence.map(item => item.source), source_query: { evidence: rule.evidence.map(item => item.source) },
      window: { from: new Date(+now - 7 * 86400000).toISOString(), to: now.toISOString() } }, now);
    const run = createIntakeRun(db, { bundle_id: bundle.id, skill_id: "memory.rule_learn.v1", status: "succeeded" }, now);
    createAttentionInboxItem(db, { source: "memory", bundle_id: bundle.id, intake_run_id: run.id,
      title: rule.text, summary: `适用范围：${ruleScopeLabel(db, rule.scope, rule.scope_id)}\n依据：\n` +
        rule.evidence.map(item => `${item.source}：${item.text}`).join("\n"),
      primary_intent: RULE_SUGGESTION_INTENT, suggested_actions: ["rule_accept", "rule_decline"], confidence: 1,
      evidence_refs: rule.evidence.map(item => item.source), schema_item: rule }, now);
    return true;
  }).immediate();
}
