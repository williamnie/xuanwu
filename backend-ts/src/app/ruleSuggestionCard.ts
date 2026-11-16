import type { RunnerDatabase } from "../db/database.ts";
import { getAttentionInboxItem } from "../db/repositories/intakeRuns.ts";
import type { RuleSuggestion } from "../pi/memory/ruleSuggestions.ts";
import type { AppCard } from "./appContract.ts";
export function ruleSuggestionCard(db: RunnerDatabase, id: number): AppCard | null {
  const item = getAttentionInboxItem(db, id);
  if (!item || item.primary_intent !== "rule_suggestion" || item.status !== "new") return null;
  const rule = item.schema_item as RuleSuggestion;
  return { schema: "app.card.v1", id: `rule:${id}`, kind: "decide", tone: "wait", label: "要你定 · 规矩",
    subject_ref: { type: "rule_suggestion", id: String(id) }, headline: rule.text,
    body: item.summary.split("\n依据：")[0],
    evidence: rule.evidence.map(item => ({ label: "纠正依据", text: item.text, source_ref: item.source })),
    risk: "low", primary: { label: "记下这条规矩", decision: "approve" },
    secondary: [{ label: "不对", decision: "reject" }], updated_at: item.updated_at };
}
