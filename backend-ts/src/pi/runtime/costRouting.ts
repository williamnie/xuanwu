/**
 * 省钱路由：一次 Pi 会话用哪档模型、思考多深、带什么缓存键。
 *
 * 2026-12 实测（runner.db 的 runtime_context_budget_observed）：每天 API 花费里，主人自己的对话只占一半左右，
 * 另一半是后台：管事回合（matters/brief）、验收与派活审查（acceptance）、故障恢复（recovery）。
 * 这些后台会话原来全都用主人对话的模型和思考档（xhigh），而且每个会话的缓存键都不同，
 * 第一步调用的缓存命中是 0，每次都要全价写一遍约 3 万 token 的固定提示词。
 *
 * - 主人对话：模型、思考档都照主人设置的来，不动。
 * - 后台管事回合：还是对话模型（玄武只有一个大脑），思考档最多 medium。
 * - 内部结构化任务（acceptance / recovery / memory_reflection）：用便宜档（`pi.model_policy.triage`，没设时回落到对话模型），
 *   思考档按任务封顶。
 * - 缓存键：同一类会话共用一个固定的 prompt_cache_key，让跨会话的固定前缀（工具 + 规则）能命中缓存；
 *   OpenAI 系接口要 24 小时缓存，隔一阵再说话不用全价重写整段上下文。
 */
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { RunnerDatabase } from "../../db/database.ts";
import type { PiAgent } from "../../db/repositories/pi.ts";
import { resolveModelFor } from "./modelPolicy.ts";
import type { PiRuntimePromptProfile } from "./runtimePromptProfile.ts";

/** 后台回合（pi/brain/brainTurn.ts）的 source。 */
export const BRAIN_BACKGROUND_SOURCE = "pi_main";

const THINKING_ORDER: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh"];

/** 各类后台会话的思考档上限；主人对话不在这里，不封顶。 */
const THINKING_CAP: Record<Exclude<PiRuntimePromptProfile, "chat">, ThinkingLevel> & { background_chat: ThinkingLevel } = {
  background_chat: "medium",
  acceptance: "medium",
  recovery: "low",
  memory_reflection: "low"
};

type RoutingInput = { agent: PiAgent; promptProfile: PiRuntimePromptProfile; source?: string };

/** 这次会话实际用的 agent：主人对话原样返回，其余换模型或封顶思考档。 */
export function runtimeAgentFor(db: RunnerDatabase, input: RoutingInput): PiAgent {
  if (input.promptProfile === "chat") {
    return input.source === BRAIN_BACKGROUND_SOURCE ? capThinking(input.agent, THINKING_CAP.background_chat) : input.agent;
  }
  // 只有主人明确配了便宜档才换模型；没配时沿用调用方给的 agent（不回落去读库里的对话模型，免得换掉调用方指定的模型）。
  const triage = resolveModelFor(db, "triage");
  const routed = triage?.source === "purpose" ? { ...input.agent, model_provider: triage.provider, model_id: triage.model } : input.agent;
  return capThinking(routed, THINKING_CAP[input.promptProfile]);
}

/** 同一类会话共用的缓存键（OpenAI prompt_cache_key 最长 64 字符）。 */
export function runtimeCacheKey(input: { promptProfile: PiRuntimePromptProfile; source?: string }): string {
  if (input.promptProfile !== "chat") return `xuanwu-${input.promptProfile}`;
  return input.source === BRAIN_BACKGROUND_SOURCE ? "xuanwu-main" : "xuanwu-chat";
}

export function capThinking(agent: PiAgent, cap: ThinkingLevel): PiAgent {
  const current = THINKING_ORDER.indexOf(agent.thinking_level as ThinkingLevel);
  const limit = THINKING_ORDER.indexOf(cap);
  // 没设或认不出的档位按 medium 算（与 normalizeThinkingLevel 一致），再和上限比。
  const effective = current === -1 ? THINKING_ORDER.indexOf("medium") : current;
  return effective > limit ? { ...agent, thinking_level: cap } : agent;
}

type PayloadHook = (params: unknown, model: unknown) => unknown | Promise<unknown>;
type StreamOptions = { onPayload?: PayloadHook; cacheRetention?: string } & Record<string, unknown>;

/**
 * OpenAI 系接口默认的提示词缓存只保留几分钟：主人隔一阵再说话、后台隔一阵再跑，整段上下文就得全价重写。
 * 这些接口改要 24 小时缓存（服务商不支持时 SDK 不发这个字段）；Anthropic 的长缓存写入要加价，不改。
 */
export function preferredCacheRetention(model: unknown): "long" | undefined {
  const api = model && typeof model === "object" ? String((model as { api?: unknown }).api ?? "") : "";
  return api.startsWith("openai-") || api.startsWith("azure-openai-") ? "long" : undefined;
}
type StreamingRuntime = { streamSimple: (model: never, context: never, options?: never) => unknown };

/**
 * 把这个模型运行时发出的请求的 prompt_cache_key 换成固定值。只改已经带了这个字段的请求
 * （OpenAI 兼容接口；关了缓存时 SDK 不带，这里也不加），其他服务商的请求原样发出。
 */
export function installStableCacheKey(runtime: StreamingRuntime, key: string): void {
  const original = runtime.streamSimple.bind(runtime) as (model: unknown, context: unknown, options?: StreamOptions) => unknown;
  (runtime as { streamSimple: unknown }).streamSimple = (model: unknown, context: unknown, options?: StreamOptions) => {
    const upstream = options?.onPayload;
    return original(model, context, {
      ...options,
      cacheRetention: options?.cacheRetention ?? preferredCacheRetention(model),
      onPayload: async (params: unknown, payloadModel: unknown) => {
        const next = upstream ? await upstream(params, payloadModel) : undefined;
        return withCacheKey(next === undefined ? params : next, key);
      }
    });
  };
}

export function withCacheKey(params: unknown, key: string): unknown {
  if (!params || typeof params !== "object" || Array.isArray(params)) return params;
  const record = params as Record<string, unknown>;
  if (typeof record.prompt_cache_key !== "string" || record.prompt_cache_key === "") return params;
  return { ...record, prompt_cache_key: key };
}
