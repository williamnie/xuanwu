/**
 * TD-3 第 4 节：Inbox 放权规则表 `pi_autonomy_rules`。
 *
 * 两类写入严格分开：
 * - 计数与系统字段（streak、approved_count、rejected_count、auto_runs、suggested_at、memory_item_id、label）
 *   是系统行为，任何调用方都可以写，但这些函数**不碰 mode 与 updated_by**；
 * - `mode` 只能经 `setAutonomyRuleMode` / `upsertAutonomyRuleMode` / `resetAutonomyRulesToAsk` 写入，
 *   `updated_by` 必须是已认证的用户。第 6 节要求这三个函数只从 HTTP 用户操作的处理器调用，
 *   由 `autonomyRuleModeCallers.test.ts` 扫描调用方。
 *
 * `updated_by = ''` 表示该行从未被用户设置过（第一次遇到某类别时系统自动建的计数行），判定时不算"显式 mode"。
 */
import type { RunnerDatabase } from "../../database.ts";
import { cleanString } from "../../../util/values.ts";

export const AUTONOMY_MODES = ["ask", "auto", "deny"] as const;
export type AutonomyMode = (typeof AUTONOMY_MODES)[number];
export const AUTONOMY_SCOPE_KINDS = ["chat", "person", "source"] as const;
export type AutonomyScopeKind = (typeof AUTONOMY_SCOPE_KINDS)[number];

export type AutonomyRuleRecord = {
  id: number;
  action_type: string;
  source: string;
  scope_kind: AutonomyScopeKind;
  scope_key: string;
  origin: string;
  mode: AutonomyMode;
  label: string;
  streak: number;
  approved_count: number;
  rejected_count: number;
  auto_runs: number;
  suggested_at: string;
  memory_item_id: string;
  updated_by: string;
  updated_at: string;
};

export type AutonomyCategoryKey = {
  action_type: string;
  source: string;
  scope_kind: AutonomyScopeKind;
  scope_key: string;
  origin?: string;
};

export type AutonomyModeChange = { before: AutonomyRuleRecord; after: AutonomyRuleRecord };

const COLUMNS = `id, action_type, source, scope_kind, scope_key, origin, mode, label, streak, approved_count, rejected_count,
  auto_runs, suggested_at, memory_item_id, updated_by, updated_at`;

export function isAutonomyMode(value: unknown): value is AutonomyMode {
  return typeof value === "string" && (AUTONOMY_MODES as readonly string[]).includes(value);
}

export function isAutonomyScopeKind(value: unknown): value is AutonomyScopeKind {
  return typeof value === "string" && (AUTONOMY_SCOPE_KINDS as readonly string[]).includes(value);
}

export function getAutonomyRule(db: RunnerDatabase, id: number): AutonomyRuleRecord | null {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const row = db.sqlite.query<Record<string, unknown>, [number]>(`select ${COLUMNS} from pi_autonomy_rules where id=?`).get(id);
  return row ? mapRule(row) : null;
}

export function findAutonomyRule(db: RunnerDatabase, key: AutonomyCategoryKey): AutonomyRuleRecord | null {
  const normalized = normalizeKey(key);
  const row = db.sqlite.query<Record<string, unknown>, [string, string, string, string, string]>(
    `select ${COLUMNS} from pi_autonomy_rules where action_type=? and source=? and scope_kind=? and scope_key=? and origin=?`
  ).get(normalized.action_type, normalized.source, normalized.scope_kind, normalized.scope_key, normalized.origin);
  return row ? mapRule(row) : null;
}

export function listAutonomyRules(db: RunnerDatabase, filter: { mode?: AutonomyMode; source?: string } = {}): AutonomyRuleRecord[] {
  const where: string[] = [];
  const args: string[] = [];
  if (filter.mode) { where.push("mode=?"); args.push(filter.mode); }
  if (filter.source) { where.push("source=?"); args.push(filter.source); }
  return db.sqlite.query<Record<string, unknown>, string[]>(
    `select ${COLUMNS} from pi_autonomy_rules${where.length ? ` where ${where.join(" and ")}` : ""} order by updated_at desc, id desc`
  ).all(...args).map(mapRule);
}

/** 第 3.2 节：一个 Inbox 动作最多匹配会话级、人级、来源级三条规则。只读，不建行。 */
export function matchingAutonomyRules(
  db: RunnerDatabase, input: { action_type: string; source: string; chat_id: number; person_key: string }
): { chat: AutonomyRuleRecord | null; person: AutonomyRuleRecord | null; source: AutonomyRuleRecord | null } {
  const base = { action_type: input.action_type, source: input.source };
  return {
    chat: input.chat_id > 0 ? findAutonomyRule(db, { ...base, scope_kind: "chat", scope_key: String(input.chat_id) }) : null,
    person: cleanString(input.person_key) ? findAutonomyRule(db, { ...base, scope_kind: "person", scope_key: input.person_key }) : null,
    source: findAutonomyRule(db, { ...base, scope_kind: "source", scope_key: "" })
  };
}

/** 第 4 节：第一次遇到某类别时自动建一行 `ask`（计数用）。已存在时只补空 label，不改 mode。 */
export function ensureAutonomyRule(db: RunnerDatabase, key: AutonomyCategoryKey, label = "", timestamp = new Date()): AutonomyRuleRecord {
  const normalized = normalizeKey(key);
  db.sqlite.run(
    `insert into pi_autonomy_rules (action_type, source, scope_kind, scope_key, origin, label, updated_at)
       values (?, ?, ?, ?, ?, ?, ?)
       on conflict(action_type, source, scope_kind, scope_key, origin) do update set
         label=case when pi_autonomy_rules.label='' then excluded.label else pi_autonomy_rules.label end`,
    [normalized.action_type, normalized.source, normalized.scope_kind, normalized.scope_key, normalized.origin,
      cleanString(label).slice(0, 200), timestamp.toISOString()]
  );
  return findAutonomyRule(db, normalized)!;
}

// ---- 计数与系统字段（第 7 节）：不改 mode ----

export function recordAutonomyApproval(db: RunnerDatabase, id: number): AutonomyRuleRecord {
  db.sqlite.run("update pi_autonomy_rules set streak=streak+1, approved_count=approved_count+1 where id=?", [id]);
  return mustGet(db, id);
}

export function recordAutonomyRejection(db: RunnerDatabase, id: number): AutonomyRuleRecord {
  db.sqlite.run("update pi_autonomy_rules set streak=0, rejected_count=rejected_count+1 where id=?", [id]);
  return mustGet(db, id);
}

export function resetAutonomyStreak(db: RunnerDatabase, id: number): AutonomyRuleRecord {
  db.sqlite.run("update pi_autonomy_rules set streak=0 where id=?", [id]);
  return mustGet(db, id);
}

export function recordAutonomyAutoRun(db: RunnerDatabase, id: number): AutonomyRuleRecord {
  db.sqlite.run("update pi_autonomy_rules set auto_runs=auto_runs+1 where id=?", [id]);
  return mustGet(db, id);
}

export function markAutonomySuggested(db: RunnerDatabase, id: number, timestamp = new Date()): AutonomyRuleRecord {
  db.sqlite.run("update pi_autonomy_rules set suggested_at=? where id=?", [timestamp.toISOString(), id]);
  return mustGet(db, id);
}

export function setAutonomyRuleMemoryItem(db: RunnerDatabase, id: number, memoryItemId: string): AutonomyRuleRecord {
  db.sqlite.run("update pi_autonomy_rules set memory_item_id=? where id=?", [cleanString(memoryItemId), id]);
  return mustGet(db, id);
}

// ---- mode 写入（第 6 节）：只从 HTTP 用户操作的处理器调用 ----

/** 改一条规则的 mode。`updatedBy` 必须是已认证的用户；mode 不变时也刷新 updated_by，使该行成为显式规则。 */
export function setAutonomyRuleMode(
  db: RunnerDatabase, id: number, mode: AutonomyMode, updatedBy: string, timestamp = new Date()
): AutonomyModeChange {
  const actor = requireUserActor(updatedBy);
  if (!isAutonomyMode(mode)) throw new Error(`invalid autonomy mode: ${String(mode)}`);
  const before = mustGet(db, id);
  db.sqlite.run("update pi_autonomy_rules set mode=?, updated_by=?, updated_at=? where id=?", [mode, actor, timestamp.toISOString(), id]);
  return { before, after: mustGet(db, id) };
}

/** 按类别写 mode，类别不存在时先建行（"批准，以后同类自动"选了人级或来源级时可能还没有这一行）。 */
export function upsertAutonomyRuleMode(
  db: RunnerDatabase, key: AutonomyCategoryKey, mode: AutonomyMode, updatedBy: string, label = "", timestamp = new Date()
): AutonomyModeChange {
  const rule = ensureAutonomyRule(db, key, label, timestamp);
  return setAutonomyRuleMode(db, rule.id, mode, updatedBy, timestamp);
}

/** "全部改回问我"：所有 auto 改为 ask，计数保留。返回实际变化的规则。 */
export function resetAutonomyRulesToAsk(db: RunnerDatabase, updatedBy: string, timestamp = new Date()): AutonomyModeChange[] {
  const actor = requireUserActor(updatedBy);
  return listAutonomyRules(db, { mode: "auto" }).map((rule) => setAutonomyRuleMode(db, rule.id, "ask", actor, timestamp));
}

function requireUserActor(value: string): string {
  const actor = cleanString(value).slice(0, 80);
  if (actor === "") throw new Error("autonomy rule mode can only be changed by an authenticated user");
  if (/^(autonomy|inbox_autonomy|system|pi|gate|source_policy|triage)(:|$)/i.test(actor)) {
    throw new Error(`autonomy rule mode cannot be changed by ${actor}`);
  }
  return actor;
}

function normalizeKey(key: AutonomyCategoryKey): Required<AutonomyCategoryKey> {
  const scopeKind = key.scope_kind;
  if (!isAutonomyScopeKind(scopeKind)) throw new Error(`invalid autonomy scope_kind: ${String(scopeKind)}`);
  const actionType = cleanString(key.action_type);
  const source = cleanString(key.source);
  if (!actionType || !source) throw new Error("autonomy rule requires action_type and source");
  const scopeKey = scopeKind === "source" ? "" : cleanString(key.scope_key);
  if (scopeKind !== "source" && !scopeKey) throw new Error(`autonomy ${scopeKind} rule requires scope_key`);
  return { action_type: actionType, source, scope_kind: scopeKind, scope_key: scopeKey, origin: cleanString(key.origin) || "external" };
}

function mustGet(db: RunnerDatabase, id: number): AutonomyRuleRecord {
  const rule = getAutonomyRule(db, id);
  if (!rule) throw new Error(`autonomy rule ${id} not found`);
  return rule;
}

function mapRule(row: Record<string, unknown>): AutonomyRuleRecord {
  const mode = String(row.mode ?? "ask");
  const scopeKind = String(row.scope_kind ?? "chat");
  return {
    id: Number(row.id),
    action_type: String(row.action_type ?? ""),
    source: String(row.source ?? ""),
    scope_kind: isAutonomyScopeKind(scopeKind) ? scopeKind : "chat",
    scope_key: String(row.scope_key ?? ""),
    origin: String(row.origin ?? "external"),
    mode: isAutonomyMode(mode) ? mode : "ask",
    label: String(row.label ?? ""),
    streak: Number(row.streak ?? 0),
    approved_count: Number(row.approved_count ?? 0),
    rejected_count: Number(row.rejected_count ?? 0),
    auto_runs: Number(row.auto_runs ?? 0),
    suggested_at: String(row.suggested_at ?? ""),
    memory_item_id: String(row.memory_item_id ?? ""),
    updated_by: String(row.updated_by ?? ""),
    updated_at: String(row.updated_at ?? "")
  };
}
