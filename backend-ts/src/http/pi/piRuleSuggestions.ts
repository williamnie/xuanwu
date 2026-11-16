import type { RunnerDatabase } from "../../db/database.ts";
import { getAttentionInboxItem } from "../../db/repositories/intakeRuns.ts";
import { createPiMemoryItem } from "../../db/repositories/pi/memoryItems.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { refreshMemoryDigest } from "../../pi/memory/memoryDigest.ts";
import { RULE_SUGGESTION_INTENT, type RuleSuggestion } from "../../pi/memory/ruleSuggestions.ts";
import { ruleScopeExists } from "../../pi/memory/ruleLearnSources.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import { requireAutonomyUser } from "./piAutonomyApi.ts";
import type { Router } from "../router.ts";
import type { PiInboxItemsApiContext } from "./piInboxItemsApi.ts";
export function respondRuleSuggestion(db: RunnerDatabase, id: number, accept: boolean, actor: string, now = new Date()) {
  if (!actor || /^(system|pi|gate|inbox_autonomy)(:|$)/i.test(actor)) throw new HttpError(403, "user required");
  return db.transaction(() => {
    const item = getAttentionInboxItem(db, id);
    if (!item || item.primary_intent !== RULE_SUGGESTION_INTENT) throw new HttpError(404, "rule suggestion not found");
    if (item.status !== "new") throw new HttpError(409, "rule suggestion already handled");
    const rule = JSON.parse(item.schema_item_json) as RuleSuggestion;
    if (accept) {
      if (!ruleScopeExists(db, rule.scope, rule.scope_id)) throw new HttpError(409, "rule scope no longer exists");
      createPiMemoryItem(db, { id: crypto.randomUUID(), scope: rule.scope, scope_id: rule.scope_id,
        kind: "workflow", content: rule.text, authority: "user_explicit", authorized_by: actor, authorized_at: now.toISOString(),
        source_type: "rule_confirmation", source_id: String(id), memory_key: `rule_confirmation.${id}`, layer: "long_term",
        confidence: "high", citation_type: "attention", citation_id: String(id), citation_label: item.summary }, { now });
      refreshMemoryDigest(db, now, true);
    }
    db.sqlite.run("update attention_inbox_items set status=?,updated_at=? where id=?", [accept ? "actioned" : "ignored", now.toISOString(), id]);
    createPiActionEvent(db, { action_id: `rule_suggestion:${id}`, actor, event_type: "memory.rule_response",
      decision: accept ? "accept" : "decline", payload_json: JSON.stringify({ attention_item_id: id, normalized: rule.normalized }) });
    return { id, accepted: accept };
  }).immediate();
}
export function registerRuleSuggestionRoutes(router: Router, context: PiInboxItemsApiContext) {
  router.post("/api/pi/inbox/rules/:id/respond", async request => {
    const actor = requireAutonomyUser(request);
    const body = await parseJsonBody(request) as { accept?: unknown };
    if (typeof body?.accept !== "boolean") throw new HttpError(400, "accept must be boolean");
    const id = Number(new URL(request.url).pathname.split("/").at(-2));
    if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, "invalid id");
    const result = respondRuleSuggestion(context.database, id, body.accept, actor);
    context.bus?.publish({ type: "attention.rule_updated" });
    return json(result);
  });
}
