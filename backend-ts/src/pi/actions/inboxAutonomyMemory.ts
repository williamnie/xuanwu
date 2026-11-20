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

export const AUTONOMY_MEMORY_OWNER = "autonomy_rule";
const MANAGED = { managedBy: AUTONOMY_MEMORY_OWNER } as const;

const SOURCE_NAMES: Record<string, string> = {
  dingtalk: "钉钉", "feishu-user": "飞书", feishu: "飞书", gmail: "Gmail", wechat: "微信", telegram: "Telegram", slack: "Slack"
};
const ACTION_NAMES: Record<string, { noun: string; verb: string }> = {
  "reminder.create": { noun: "建提醒", verb: "建" },
  "issue.create": { noun: "建 triage issue", verb: "建" }
};

export function autonomyMemoryKey(ruleId: number): string {
  return `autonomy.rule.${ruleId}`;
}

/** 记忆正文模板，例如"钉钉里『张三（单聊）』引起的建提醒，可以直接建，不用问我。" */
export function autonomyMemoryText(rule: Pick<AutonomyRuleRecord, "action_type" | "source" | "scope_kind" | "scope_key" | "label" | "mode">): string {
  const source = SOURCE_NAMES[rule.source] ?? rule.source;
  const skill = /^skill\.run:(.+)$/.exec(rule.action_type)?.[1];
  const action = ACTION_NAMES[rule.action_type] ?? (skill ? { noun: `照上次的做法（${skill}）办的事`, verb: "办" } : { noun: rule.action_type, verb: "执行" });
  const label = rule.label || rule.scope_key;
  const scope = rule.scope_kind === "chat" ? `『${label}』这个会话`
    : rule.scope_kind === "person" ? `『${label}』这个人（跨会话）` : "任何会话";
  const tail = rule.mode === "deny" ? `不要${action.verb}，也不用问我` : `可以直接${action.verb}，不用问我`;
  return `${source}里${scope}引起的${action.noun}，${tail}。`;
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
    citation_label: `放权规则 #${rule.id}`,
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
