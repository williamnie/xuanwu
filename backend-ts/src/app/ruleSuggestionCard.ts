import type { RunnerDatabase } from "../db/database.ts";
import { getAttentionInboxItem } from "../db/repositories/intakeRuns.ts";
import type { RuleSuggestion } from "../pi/memory/ruleSuggestions.ts";
import type { AppCard } from "./appContract.ts";
import { bt } from "../i18n/text.ts";
export function ruleSuggestionCard(db: RunnerDatabase, id: number): AppCard | null {
  const item = getAttentionInboxItem(db, id);
  if (!item || item.primary_intent !== "rule_suggestion" || item.status !== "new") return null;
  const rule = item.schema_item as RuleSuggestion;
  return { schema: "app.card.v1", id: `rule:${id}`, kind: "decide", tone: "wait", label: bt("b.app.ruleSuggestionCard.1"),
    subject_ref: { type: "rule_suggestion", id: String(id) }, headline: rule.text,
    body: item.summary.split(/\n(?:依据：|Basis:)/)[0],
    evidence: rule.evidence.map(item => ({ label: bt("b.app.ruleSuggestionCard.2"), text: item.text, source_ref: item.source })),
    risk: "low", primary: { label: bt("b.app.ruleSuggestionCard.3"), decision: "approve" },
    secondary: [{ label: bt("b.app.ruleSuggestionCard.4"), decision: "reject" }], updated_at: item.updated_at };
}
