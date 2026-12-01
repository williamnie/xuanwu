/**
 * TD-3 第 8 节：规则在记忆页的呈现。规则表是真值，记忆只是它的视图，方向单向：规则 → 记忆。
 *
 * - 规则变成 auto / deny：写（或重新启用、改写）一条受管记忆：authority `user_explicit`、kind `workflow`
 *   （TD-4 第 9 节定的受管形状）、scope 全局、`source_type = managed_by = autonomy_rule`、`source_id = 规则 id`；
 *   规则的 `memory_item_id` 指回记忆。
 * - 规则回到 ask：对应记忆停用（不删，保留历史）。
 * - 受管记忆只有带 `managedBy: "autonomy_rule"` 的写入能改（TD-4 仓库层拦截），Pi 的记忆工具与反思改不了。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { createPiMemoryItem, getPiMemoryItem, getPiMemoryItemByKey, updatePiMemoryItem, type PiMemoryItem } from "../../db/repositories/pi/memoryItems.ts";
import { setAutonomyRuleMemoryItem, type AutonomyRuleRecord } from "../../db/repositories/pi/autonomyRules.ts";
import { bt } from "../../i18n/text.ts";

export const AUTONOMY_MEMORY_OWNER = "autonomy_rule";
const MANAGED = { managedBy: AUTONOMY_MEMORY_OWNER } as const;

const SOURCE_NAMES = (): Record<string, string> => ({
  dingtalk: bt("b.pi.actions.inboxAutonomyMemory.1"), "feishu-user": bt("b.pi.actions.inboxAutonomyMemory.2"), feishu: bt("b.pi.actions.inboxAutonomyMemory.2"), gmail: "Gmail", wechat: bt("b.pi.actions.inboxAutonomyMemory.3"), telegram: "Telegram", slack: "Slack"
});
const ACTION_NAMES = (): Record<string, { noun: string; verb: string }> => ({
  "reminder.create": { noun: bt("b.pi.actions.inboxAutonomyMemory.4"), verb: bt("b.pi.actions.inboxAutonomyMemory.5") },
  "issue.create": { noun: bt("b.pi.actions.inboxAutonomyMemory.6"), verb: bt("b.pi.actions.inboxAutonomyMemory.5") }
});

export function autonomyMemoryKey(ruleId: number): string {
  return `autonomy.rule.${ruleId}`;
}

/** 记忆正文模板，例如"钉钉里『张三（单聊）』引起的建提醒，可以直接建，不用问我。" */
export function autonomyMemoryText(rule: Pick<AutonomyRuleRecord, "action_type" | "source" | "scope_kind" | "scope_key" | "label" | "mode">): string {
  const source = SOURCE_NAMES()[rule.source] ?? rule.source;
  const skill = /^skill\.run:(.+)$/.exec(rule.action_type)?.[1];
  const action = ACTION_NAMES()[rule.action_type] ?? (skill ? { noun: bt("b.pi.actions.inboxAutonomyMemory.7", { skill }), verb: bt("b.pi.actions.inboxAutonomyMemory.8") } : { noun: rule.action_type, verb: bt("b.pi.actions.inboxAutonomyMemory.run") });
  const label = rule.label || rule.scope_key;
  const scope = rule.scope_kind === "chat" ? bt("b.pi.actions.inboxAutonomyMemory.9", { label })
    : rule.scope_kind === "person" ? bt("b.pi.actions.inboxAutonomyMemory.10", { label }) : bt("b.pi.actions.inboxAutonomyMemory.11");
  const tail = rule.mode === "deny" ? bt("b.pi.actions.inboxAutonomyMemory.12", { verb: action.verb }) : bt("b.pi.actions.inboxAutonomyMemory.13", { verb: action.verb });
  return bt("b.pi.actions.inboxAutonomyMemory.14", { source, scope, noun: action.noun, tail });
}

/** 规则 mode 变化后调用，使记忆与规则一致。返回当前对应的记忆（没有则 null）。 */
export function syncAutonomyRuleMemory(db: RunnerDatabase, rule: AutonomyRuleRecord): PiMemoryItem | null {
  const existing = linkedMemory(db, rule);
  if (rule.mode === "ask") {
    if (!existing) return null;
    if (existing.id !== rule.memory_item_id) setAutonomyRuleMemoryItem(db, rule.id, existing.id);
    return existing.disabled ? existing : updatePiMemoryItem(db, existing.id, { disabled: 1 }, MANAGED);
  }
  const content = autonomyMemoryText(rule);
  if (existing) {
    if (existing.id !== rule.memory_item_id) setAutonomyRuleMemoryItem(db, rule.id, existing.id);
    if (existing.content === content && !existing.disabled) return existing;
    return updatePiMemoryItem(db, existing.id, { content, disabled: 0, authorized_by: rule.updated_by, authorized_at: new Date().toISOString() }, MANAGED);
  }
  const created = createPiMemoryItem(db, {
    id: `autonomy-rule-${rule.id}`,
    scope: "global",
    scope_id: "runner",
    kind: "workflow",
    content,
    memory_key: autonomyMemoryKey(rule.id),
    authority: "user_explicit",
    authorized_by: rule.updated_by,
    authorized_at: new Date().toISOString(),
    source_type: AUTONOMY_MEMORY_OWNER,
    source_id: String(rule.id),
    citation_type: "autonomy_rule",
    citation_id: String(rule.id),
    citation_label: bt("b.pi.actions.inboxAutonomyMemory.15", { id: rule.id }),
    managed_by: AUTONOMY_MEMORY_OWNER,
    layer: "long_term",
    confidence: "high"
  }, MANAGED);
  setAutonomyRuleMemoryItem(db, rule.id, created.id);
  return created;
}

function linkedMemory(db: RunnerDatabase, rule: AutonomyRuleRecord): PiMemoryItem | null {
  const byId = rule.memory_item_id ? getPiMemoryItem(db, rule.memory_item_id) : null;
  if (byId && byId.managed_by === AUTONOMY_MEMORY_OWNER && byId.source_id === String(rule.id)) return byId;
  const byKey = getPiMemoryItemByKey(db, "global", "runner", autonomyMemoryKey(rule.id));
  return byKey && byKey.managed_by === AUTONOMY_MEMORY_OWNER ? byKey : null;
}
