/**
 * 每日模型预算闸门：玄武的所有模型调用（主人对话、后台回合、验收、分拣……）都经 createPiModelRuntime，
 * 这里在每次发请求前检查当天已花多少，超过预算就拒绝；每次调用结束把用量和估算花费记进 pi_model_usage。
 * 当天第一次到线时原样给主人发一条消息（不经模型），第二天 0 点（本机时区）自动恢复；
 * 当天要继续用，调高每日预算即可（PUT /api/pi/budget）。
 *
 * 花费是估算：按 `pi.budget.prices` 里每个模型的单价（美元 / 百万 token）算；没配价格的模型按 FALLBACK_PRICE。
 * FALLBACK_PRICE 是按 2026-12-04..09 账单倒推的 gpt-6.x-sol 价格，偏贵，宁可早停也不超支。
 * Codex 执行任务走订阅额度，不经这里，也不计入；主对话用 ChatGPT 登录（codex_login）时同理，只记 token、不记钱、不拦。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { bt } from "../../i18n/text.ts";
import { dayKey } from "../../usage/helpers.ts";
import { sendContactMessage } from "../contact/contactDelivery.ts";

export const MODEL_BUDGET_KEY = "pi.budget";
const NOTIFIED_KEY = "pi.budget.notified_day";
export const DEFAULT_DAILY_USD = 3.5;

export type ModelPrice = { input: number; cached: number; output: number };
export type BudgetSettings = { daily_usd: number; prices: Record<string, ModelPrice> };

/** 没配价格的模型按这个算（美元 / 百万 token）。 */
export const FALLBACK_PRICE: ModelPrice = { input: 2.5, cached: 0.25, output: 20 };

export class ModelBudgetExceededError extends Error {
  constructor(readonly spentUsd: number, readonly dailyUsd: number) {
    super(bt("b.pi.runtime.modelBudget.exceeded", { spent: spentUsd.toFixed(2), daily: dailyUsd.toFixed(2) }));
  }
}

export class ModelBudgetValidationError extends Error {}

export function readBudgetSettings(db: RunnerDatabase): BudgetSettings {
  const row = db.sqlite.query<{ value: string }, [string]>("select value from app_preferences where key=?").get(MODEL_BUDGET_KEY);
  try {
    const parsed = row ? JSON.parse(row.value) as Record<string, unknown> : {};
    return { daily_usd: positiveNumber(parsed.daily_usd) ?? DEFAULT_DAILY_USD, prices: parsePrices(parsed.prices, false) };
  } catch {
    return { daily_usd: DEFAULT_DAILY_USD, prices: {} };
  }
}

export function saveBudgetSettings(db: RunnerDatabase, input: unknown, now = new Date()): BudgetSettings {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new ModelBudgetValidationError("budget must be an object");
  const record = input as Record<string, unknown>;
  const current = readBudgetSettings(db);
  const daily = record.daily_usd === undefined ? current.daily_usd : positiveNumber(record.daily_usd);
  if (daily === undefined) throw new ModelBudgetValidationError("daily_usd must be a positive number");
  const settings: BudgetSettings = { daily_usd: daily, prices: record.prices === undefined ? current.prices : parsePrices(record.prices, true) };
  db.sqlite.run(`insert into app_preferences (key, value, updated_at) values (?, ?, ?)
    on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at`, [MODEL_BUDGET_KEY, JSON.stringify(settings), now.toISOString()]);
  return settings;
}

export function priceFor(settings: BudgetSettings, provider: string, model: string): ModelPrice {
  return settings.prices[`${provider}/${model}`] ?? FALLBACK_PRICE;
}

export type ModelUsage = { input?: number; cacheRead?: number; cacheWrite?: number; output?: number };

/** 估算一次调用的花费。input 是没命中缓存的输入；cacheWrite 也按全价输入算。 */
export function estimateCostUsd(price: ModelPrice, usage: ModelUsage): number {
  const fresh = count(usage.input) + count(usage.cacheWrite);
  return (fresh * price.input + count(usage.cacheRead) * price.cached + count(usage.output) * price.output) / 1_000_000;
}

export function spentUsd(db: RunnerDatabase, now = new Date()): number {
  return db.sqlite.query<{ total: number | null }, [string]>("select sum(cost_usd) as total from pi_model_usage where day=?").get(dayKey(now))?.total ?? 0;
}

export function budgetStatus(db: RunnerDatabase, now = new Date()) {
  const settings = readBudgetSettings(db);
  const spent = spentUsd(db, now);
  return { day: dayKey(now), daily_usd: settings.daily_usd, spent_usd: round(spent), blocked: spent >= settings.daily_usd, prices: settings.prices,
    fallback_price: FALLBACK_PRICE };
}

/** 发请求前调用：当天已到预算就通知主人（每天一次）并抛 ModelBudgetExceededError。 */
export function assertWithinBudget(db: RunnerDatabase, now = new Date()): void {
  const { daily_usd: daily } = readBudgetSettings(db);
  const spent = spentUsd(db, now);
  if (spent < daily) return;
  notifyOnce(db, spent, daily, now);
  throw new ModelBudgetExceededError(spent, daily);
}

export function recordModelUsage(db: RunnerDatabase, input: { source: string; provider: string; model: string; usage: ModelUsage | undefined; free?: boolean }, now = new Date()): number {
  const usage = input.usage ?? {};
  const cost = input.free ? 0 : estimateCostUsd(priceFor(readBudgetSettings(db), input.provider, input.model), usage);
  db.sqlite.run(`insert into pi_model_usage (day, source, provider, model, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, cost_usd, created_at)
    values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [dayKey(now), input.source, input.provider, input.model, count(usage.input), count(usage.cacheRead),
    count(usage.cacheWrite), count(usage.output), cost, now.toISOString()]);
  // 这一次把当天推过了线：立刻告诉主人，不等下一次被拦。
  const { daily_usd: daily } = readBudgetSettings(db);
  const spent = spentUsd(db, now);
  if (spent >= daily) notifyOnce(db, spent, daily, now);
  return cost;
}

type StreamResult = { result?: () => Promise<{ usage?: ModelUsage; provider?: string; model?: string }> };
type StreamingRuntime = { streamSimple: (model: never, context: never, options?: never) => unknown };

/** SDK 的虚拟模型：先路由到真实模型，再对它重新调一次 streamSimple。 */
const VIRTUAL_MODEL_API = "pi-virtual";

type BudgetOptions = {
  /** 走订阅额度、不按次花钱的 provider（如 ChatGPT 登录的 openai-codex）：不受闸门拦，记 token 不记钱。 */
  subscriptionProviders?: readonly string[];
};

/**
 * 给一个模型运行时装上闸门：每次 streamSimple（completeSimple 也走它）先查预算，结束后记账。
 * 记账失败不影响调用本身。
 */
export function installModelBudget(runtime: StreamingRuntime, db: RunnerDatabase, source: string, options: BudgetOptions = {}): void {
  // 只登录 / 列模型、不发模型请求的运行时（以及测试替身）没有 streamSimple，不用装。
  if (typeof (runtime as { streamSimple?: unknown })?.streamSimple !== "function") return;
  const original = runtime.streamSimple.bind(runtime) as (model: unknown, context: unknown, options?: unknown) => StreamResult;
  const subscription = new Set(options.subscriptionProviders ?? []);
  (runtime as { streamSimple: unknown }).streamSimple = (model: { provider?: string; id?: string; api?: string }, context: unknown, options?: unknown) => {
    // 虚拟模型路由后会以真实模型再进这里一次，查预算和记账都留给那一次，免得一次调用记两遍。
    if (model?.api === VIRTUAL_MODEL_API) return original(model, context, options);
    const free = subscription.has(model?.provider ?? "");
    if (!free) assertWithinBudget(db);
    const stream = original(model, context, options);
    void stream.result?.().then((message) => {
      recordModelUsage(db, { source, provider: message?.provider || model?.provider || "", model: message?.model || model?.id || "", usage: message?.usage, free });
    }).catch((error: unknown) => {
      console.warn("[budget] failed to record model usage:", error instanceof Error ? error.message : error);
    });
    return stream;
  };
}

function notifyOnce(db: RunnerDatabase, spent: number, daily: number, now: Date): void {
  const day = dayKey(now);
  const claimed = db.transaction(() => {
    const previous = db.sqlite.query<{ value: string }, [string]>("select value from app_preferences where key=?").get(NOTIFIED_KEY)?.value;
    if (previous === day) return false;
    db.sqlite.run(`insert into app_preferences (key, value, updated_at) values (?, ?, ?)
      on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at`, [NOTIFIED_KEY, day, now.toISOString()]);
    return true;
  }).immediate();
  if (!claimed) return;
  try {
    sendContactMessage(db, {
      kind: "pi_user_notice", idempotencyKey: `model-budget:${day}`, urgent: true, bypassHold: true, bypassCap: true, now,
      text: bt("b.pi.runtime.modelBudget.notice", { spent: spent.toFixed(2), daily: daily.toFixed(2) }),
      payload: { source: "model_budget", day, spent_usd: round(spent), daily_usd: daily }
    });
  } catch (error) {
    console.warn("[budget] failed to notify owner:", error instanceof Error ? error.message : error);
  }
}

function parsePrices(value: unknown, strict: boolean): Record<string, ModelPrice> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    if (strict) throw new ModelBudgetValidationError("prices must be an object keyed by provider/model");
    return {};
  }
  const prices: Record<string, ModelPrice> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const price = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
    const parsed = { input: nonNegative(price.input), cached: nonNegative(price.cached), output: nonNegative(price.output) };
    if (!key.includes("/") || parsed.input === undefined || parsed.cached === undefined || parsed.output === undefined) {
      if (strict) throw new ModelBudgetValidationError(`price for ${key} needs provider/model key and input, cached, output (USD per 1M tokens)`);
      continue;
    }
    prices[key] = parsed as ModelPrice;
  }
  return prices;
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function nonNegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function round(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}
