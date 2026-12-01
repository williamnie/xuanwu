import type { RunnerDatabase } from "../../db/database.ts";
import { createContextBundle } from "../../db/repositories/contextBundles.ts";
import { createAttentionInboxItem, createIntakeRun } from "../../db/repositories/intakeRuns.ts";
import { ruleScopeLabel, type RuleEvidence } from "./ruleLearnSources.ts";
import { bt } from "../../i18n/text.ts";
export const RULE_SUGGESTION_INTENT = "rule_suggestion";
export type RuleSuggestion = { text: string; scope: string; scope_id: string; evidence: RuleEvidence[]; normalized: string };
export function normalizeRuleText(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]/gu, "");
}
/**
 * 同一条规矩：文字归一后相同（跨范围），或同一范围里用到了同一条纠正依据。
 * 模型每次换个说法总结同一批纠正，只比文字会每天多出一张几乎一样的卡。
 */
function sameRule(previous: Partial<RuleSuggestion>, rule: RuleSuggestion, sources: Set<string>): boolean {
  if (previous.normalized === rule.normalized) return true;
  if (previous.scope !== rule.scope || previous.scope_id !== rule.scope_id) return false;
  return (previous.evidence ?? []).some(item => sources.has(item.source));
}
/** Cross-scope cooldown is intentional: a rejected sentence must not return under a different scope. */
export function createRuleSuggestion(db: RunnerDatabase, rule: RuleSuggestion, now: Date): boolean {
  return db.transaction(() => {
    const previous = db.sqlite.query<{ status: string; updated_at: string; schema_item_json: string }, [string]>(`select status,updated_at,schema_item_json
      from attention_inbox_items where primary_intent=? and json_valid(schema_item_json)`).all(RULE_SUGGESTION_INTENT);
    const sources = new Set(rule.evidence.map(item => item.source));
    if (previous.some(row => (row.status !== "ignored" || +now - Date.parse(row.updated_at) < 7 * 86400000)
      && sameRule(JSON.parse(row.schema_item_json) as Partial<RuleSuggestion>, rule, sources))) return false;
    const bundle = createContextBundle(db, { source: "memory", created_by: "system", reason: RULE_SUGGESTION_INTENT,
      trigger: "schedule", event_refs: [], evidence_refs: rule.evidence.map(item => item.source), source_query: { evidence: rule.evidence.map(item => item.source) },
      window: { from: new Date(+now - 7 * 86400000).toISOString(), to: now.toISOString() } }, now);
    const run = createIntakeRun(db, { bundle_id: bundle.id, skill_id: "memory.rule_learn.v1", status: "succeeded" }, now);
    createAttentionInboxItem(db, { source: "memory", bundle_id: bundle.id, intake_run_id: run.id,
      title: rule.text, summary: bt("b.pi.memory.ruleSuggestions.1", { ruleScopeLabel: ruleScopeLabel(db, rule.scope, rule.scope_id) }) +
        rule.evidence.map(item => bt("b.pi.memory.ruleSuggestions.2", { source: item.source, text: item.text })).join("\n"),
      primary_intent: RULE_SUGGESTION_INTENT, suggested_actions: ["rule_accept", "rule_decline"], confidence: 1,
      evidence_refs: rule.evidence.map(item => item.source), schema_item: rule }, now);
    return true;
  }).immediate();
}
