/**
 * TD-8 A3「按用途分模型」：系统设置 `pi.model_policy`（存在 app_preferences）。
 *
 * ```jsonc
 * { "chat": { "provider": "anthropic", "model": "…" }, "triage": null }
 * ```
 *
 * - `chat` 必填，其余为 null 时回落到 chat。
 * - v0.4.0 M2.8：只有两档（大纲 §3）。chat 是玄武唯一的大脑（对话、后台管事、写简报都用它）；
 *   triage 是便宜档（分拣、抽取、摘要、记忆整理）。原来的 memory、brief 两档并入，旧数据和旧客户端带上时忽略。
 * - 还没保存过策略（或 chat 缺失）时，chat 取 PI Supervisor 已配置的模型（升级前唯一的模型设置），保证老数据不用迁移。
 * - 保存时 chat 同步写回 Supervisor 的 model_provider/model_id，现有对话运行时继续从那里取模型；
 *   反过来经 PATCH /api/pi/supervisor 改模型时 `syncModelPolicyChat` 把 chat 跟上，两处不会分叉。
 * - 只改玄武自己的设置，不写任何 Pi 配置文件。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getPiSupervisor, updatePiSupervisor } from "../../db/repositories/pi.ts";
import { bt } from "../../i18n/text.ts";

export const MODEL_POLICY_PREFERENCE_KEY = "pi.model_policy";
export const MODEL_PURPOSES = ["chat", "triage"] as const;
/** 已并掉的用途：M2.6 通知改写不再调模型；M2.8 memory 并入 triage、brief 并入 chat。旧客户端还会带上这些键，忽略即可。 */
const RETIRED_PURPOSES = new Set(["notification", "memory", "brief"]);
export type ModelPurpose = typeof MODEL_PURPOSES[number];
export type ModelChoice = { provider: string; model: string };
export type ModelPolicy = { chat: ModelChoice | null } & Record<Exclude<ModelPurpose, "chat">, ModelChoice | null>;
export type ResolvedModel = ModelChoice & {
  purpose: ModelPurpose;
  /** purpose：该用途自己配置的；chat：回落到对话模型；supervisor：策略里没有 chat，取 Supervisor 的模型。 */
  source: "purpose" | "chat" | "supervisor";
};

export class ModelPolicyValidationError extends Error {}

const EMPTY_POLICY: ModelPolicy = { chat: null, triage: null };

export function isModelPurpose(value: unknown): value is ModelPurpose {
  return typeof value === "string" && (MODEL_PURPOSES as readonly string[]).includes(value);
}

/** 读已保存的策略；坏数据按未设置处理（不抛错，免得一处坏设置让所有模型调用都失败）。 */
export function storedModelPolicy(db: RunnerDatabase): ModelPolicy {
  const row = db.sqlite.query<{ value: unknown }, [string]>("select value from app_preferences where key=?").get(MODEL_POLICY_PREFERENCE_KEY);
  if (typeof row?.value !== "string") return { ...EMPTY_POLICY };
  try {
    const parsed = JSON.parse(row.value) as Record<string, unknown>;
    const policy = { ...EMPTY_POLICY };
    for (const purpose of MODEL_PURPOSES) policy[purpose] = choiceOrNull(parsed?.[purpose]);
    return policy;
  } catch {
    return { ...EMPTY_POLICY };
  }
}

/** 给网页看的策略：chat 缺失时填上 Supervisor 的模型。 */
export function effectiveModelPolicy(db: RunnerDatabase): ModelPolicy {
  const policy = storedModelPolicy(db);
  return { ...policy, chat: policy.chat ?? supervisorChoice(db) };
}

/** 某个用途该用哪个模型；连对话模型都没有时返回 null。 */
export function resolveModelFor(db: RunnerDatabase, purpose: ModelPurpose): ResolvedModel | null {
  const policy = storedModelPolicy(db);
  const own = purpose === "chat" ? null : policy[purpose];
  if (own) return { ...own, purpose, source: "purpose" };
  if (policy.chat) return { ...policy.chat, purpose, source: purpose === "chat" ? "purpose" : "chat" };
  const supervisor = supervisorChoice(db);
  return supervisor ? { ...supervisor, purpose, source: "supervisor" } : null;
}

export function parseModelPolicy(input: unknown): ModelPolicy {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new ModelPolicyValidationError(bt("b.pi.runtime.modelPolicy.1"));
  const record = input as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!isModelPurpose(key) && !RETIRED_PURPOSES.has(key)) throw new ModelPolicyValidationError(bt("b.pi.runtime.modelPolicy.3", { key, value: MODEL_PURPOSES.join(bt("b.pi.runtime.modelPolicy.2")) }));
  }
  const policy = { ...EMPTY_POLICY };
  for (const purpose of MODEL_PURPOSES) {
    const value = record[purpose];
    if (value === undefined || value === null) continue;
    policy[purpose] = parseChoice(value, purpose);
  }
  if (!policy.chat) throw new ModelPolicyValidationError(bt("b.pi.runtime.modelPolicy.4"));
  return policy;
}

export function saveModelPolicy(db: RunnerDatabase, input: unknown, now = new Date()): ModelPolicy {
  const policy = parseModelPolicy(input);
  const chat = policy.chat as ModelChoice;
  db.sqlite.transaction(() => {
    db.sqlite.run(
      `insert into app_preferences (key, value, updated_at) values (?, ?, ?)
       on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at`,
      [MODEL_POLICY_PREFERENCE_KEY, JSON.stringify(policy), now.toISOString()]
    );
    const supervisor = getPiSupervisor(db);
    if (supervisor && (supervisor.model_provider !== chat.provider || supervisor.model_id !== chat.model)) {
      updatePiSupervisor(db, { model_provider: chat.provider, model_id: chat.model });
    }
  })();
  return policy;
}

/** Supervisor 的模型被别处改了：已保存的策略里 chat 跟上（没保存过策略就什么都不做）。 */
export function syncModelPolicyChat(db: RunnerDatabase, now = new Date()): void {
  const row = db.sqlite.query<{ value: unknown }, [string]>("select value from app_preferences where key=?").get(MODEL_POLICY_PREFERENCE_KEY);
  if (typeof row?.value !== "string") return;
  const chat = supervisorChoice(db);
  if (!chat) return;
  const policy = storedModelPolicy(db);
  if (policy.chat?.provider === chat.provider && policy.chat.model === chat.model) return;
  db.sqlite.run("update app_preferences set value=?, updated_at=? where key=?", [JSON.stringify({ ...policy, chat }), now.toISOString(), MODEL_POLICY_PREFERENCE_KEY]);
}

function supervisorChoice(db: RunnerDatabase): ModelChoice | null {
  const supervisor = getPiSupervisor(db);
  if (!supervisor?.model_provider || !supervisor.model_id) return null;
  return { provider: supervisor.model_provider, model: supervisor.model_id };
}

function choiceOrNull(value: unknown): ModelChoice | null {
  try {
    return value === null || value === undefined ? null : parseChoice(value, "chat");
  } catch {
    return null;
  }
}

function parseChoice(value: unknown, purpose: ModelPurpose): ModelChoice {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ModelPolicyValidationError(bt("b.pi.runtime.modelPolicy.5", { purpose }));
  const { provider, model } = value as Record<string, unknown>;
  if (typeof provider !== "string" || provider.trim() === "" || provider.length > 128) {
    throw new ModelPolicyValidationError(bt("b.pi.runtime.modelPolicy.6", { purpose }));
  }
  if (typeof model !== "string" || model.trim() === "" || model.length > 256) {
    throw new ModelPolicyValidationError(bt("b.pi.runtime.modelPolicy.7", { purpose }));
  }
  return { provider: provider.trim(), model: model.trim() };
}
