/**
 * R1：仓库里唯一的直接模型调用入口（Pi 会话仍走 createPiRuntimeSession）。
 *
 * 复用 PI 的模型配置与鉴权，调用一次模型，不创建 AgentSession、不挂工具。模型按用途取：
 * `BRAIN_PURPOSES[purpose]` 对应 `pi.model_policy` 的档位（未设置时回落到对话模型）；调用方可传 `pick` 覆盖。
 * 没有可用模型时抛 TriageModelUnavailableError。每次调用（成功或失败）记一条 brain.model_call。
 *
 * 函数体从原 `createPiTriageModel`（pi/inbox/triageModel.ts）原样搬来，默认参数不变。
 */
import { dirname } from "node:path";
import type { ThinkingLevel } from "@earendil-works/pi-ai";
import type { RunnerDatabase } from "../../db/database.ts";
import { getPiSupervisor } from "../../db/repositories/pi.ts";
import { installPiProviderSecretOverride } from "../../security/secrets/piProviderRuntime.ts";
import { loadSmokeRuntime, resolveDefaultRepoRoot } from "../../spikes/piSmokeSupport.ts";
import { positiveInteger } from "../../util/values.ts";
import { createPiModelRuntime, selectedCredentialSource } from "../runtime/piModelRuntime.ts";
import { resolveModelFor } from "../runtime/modelPolicy.ts";
import { TriageModelUnavailableError, type TriageModel } from "../inbox/triageRunner.ts";
import { httpResponseLog, providerErrorFields, recordBrainCall, type TriageCallLog } from "./brainCallLog.ts";
import { BRAIN_PURPOSES, type BrainPurpose } from "./brainPurposes.ts";
import { preferredCacheRetention } from "../runtime/costRouting.ts";

export { BRAIN_MODEL_CALL_EVENT } from "./brainCallLog.ts";
export type { BrainPurpose } from "./brainPurposes.ts";

export type BrainModelOptions = {
  /** 覆盖模型；默认按用途取 `pi.model_policy` 的档位 */
  pick?: () => { model_provider: string; model_id: string } | null;
  maxTokens?: number;
  timeoutMs?: number;
  reasoning?: ThinkingLevel;
  maxRetries?: number;
  cwd?: string;
};

/** 模型没有正常结束（stopReason 不是 stop）。调用方可据此区分"没答完"和其他错误。 */
export class BrainModelStoppedError extends Error {
  constructor(readonly stopReason: string, detail = "") {
    super(`triage model stopped: ${stopReason}${detail ? ` (${detail.slice(0, 200)})` : ""}`);
  }
}

export function brainModelConfigured(db: RunnerDatabase, purpose: BrainPurpose, options: BrainModelOptions = {}): boolean {
  const target = options.pick?.() ?? policyTarget(db, purpose);
  return Boolean(target?.model_provider && target.model_id);
}

export function createBrainModel(db: RunnerDatabase, purpose: BrainPurpose, options: BrainModelOptions = {}): TriageModel {
  return async (request) => {
    const started = Date.now();
    const target = options.pick?.() ?? policyTarget(db, purpose);
    const modelName = target?.model_provider && target.model_id ? `${target.model_provider}/${target.model_id}` : "";
    const triage: TriageCallLog | undefined = purpose === "inbox_triage" && request.triageRunId !== undefined
      ? { triage_run_id: request.triageRunId, attempt: request.attempt, http_responses: [] } : undefined;
    try {
      const result = await callModel(db, purpose, target, request, options, triage);
      recordBrainCall(db, { purpose, triage, model: modelName, status: "ok", durationMs: Date.now() - started,
        inputTokens: result.inputTokens, outputTokens: result.outputTokens, usage: result.usage });
      return result;
    } catch (error) {
      recordBrainCall(db, { purpose, triage, model: modelName, status: "failed", durationMs: Date.now() - started,
        error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  };
}

type Target = { model_provider: string; model_id: string } | null;

async function callModel(db: RunnerDatabase, purpose: BrainPurpose, target: Target, request: Parameters<TriageModel>[0], options: BrainModelOptions, triage?: TriageCallLog) {
  const agent = getPiSupervisor(db);
  if (!agent || !target?.model_provider || !target.model_id) throw new TriageModelUnavailableError("no PI model configured for inbox triage");
  const sdk = await loadSmokeRuntime(resolveDefaultRepoRoot(options.cwd));
  const { piRuntimePaths, resolvePiModel } = await import("../../http/pi/piRuntime.ts");
  request.signal.throwIfAborted();
  const paths = piRuntimePaths(db);
  const runtime = await createPiModelRuntime(sdk.pi, {
    database: db, authPath: paths.authPath, modelsPath: paths.modelsPath, refreshOnCreate: false, signal: request.signal, usageSource: `brain:${purpose}`
  });
  if (selectedCredentialSource(db) !== "codex_login" || target.model_provider !== "openai-codex") {
    await installPiProviderSecretOverride(runtime, paths.modelsPath, dirname(db.path), target.model_provider);
  }
  let model;
  try {
    model = resolvePiModel({ find: (provider, id) => runtime.getModel(provider, id) }, { ...agent, ...target });
  } catch (error) {
    throw new TriageModelUnavailableError(error instanceof Error ? error.message : String(error));
  }
  const response = await runtime.completeSimple(model, {
    systemPrompt: request.systemPrompt,
    messages: [{ role: "user", content: request.userPrompt, timestamp: Date.now() }]
  }, {
    // 同一用途共用一个缓存键，固定的系统提示词才能跨调用命中缓存（pi/runtime/costRouting.ts）。
    sessionId: `xuanwu-brain-${purpose}`,
    cacheRetention: preferredCacheRetention(model),
    signal: request.signal, maxTokens: options.maxTokens ?? 8192, reasoning: options.reasoning ?? "low", toolChoice: "none",
    maxRetries: options.maxRetries ?? 1, timeoutMs: options.timeoutMs ?? 120_000,
    onResponse: triage && (response => { triage.http_responses.push(httpResponseLog(response)); })
  });
  if (triage) triage.stop_reason = response.stopReason;
  if (response.stopReason !== "stop") {
    if (triage) Object.assign(triage, providerErrorFields(response.errorMessage));
    throw new BrainModelStoppedError(response.stopReason, response.errorMessage);
  }
  const usage = response.usage;
  return {
    output: response.content.filter((part) => part.type === "text").map((part) => part.text).join(""),
    model: `${target.model_provider}/${target.model_id}`,
    inputTokens: usage ? positiveInteger(usage.input) + positiveInteger(usage.cacheRead) + positiveInteger(usage.cacheWrite) : undefined,
    outputTokens: usage?.output,
    usage: usage ? {
      cache_read_tokens: positiveInteger(usage.cacheRead), cache_write_tokens: positiveInteger(usage.cacheWrite),
      cost_usd: typeof usage.cost?.total === "number" && Number.isFinite(usage.cost.total) ? usage.cost.total : 0
    } : undefined
  };
}

function policyTarget(db: RunnerDatabase, purpose: BrainPurpose): Target {
  const resolved = resolveModelFor(db, BRAIN_PURPOSES[purpose]);
  return resolved ? { model_provider: resolved.provider, model_id: resolved.model } : null;
}
