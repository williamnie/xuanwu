/**
 * 运行时的分拣模型：复用 PI 的模型配置与鉴权，直接调用一次模型，不创建 AgentSession、不挂工具
 * （与 sessionTitleGenerator 同一做法）。分拣模型经 `resolveModelFor(db, "triage")` 取（TD-8 `pi.model_policy`，
 * 未设置时回落到对话模型）；调用方可传 `pick` 覆盖（provider / model id）。没有可用模型时抛 TriageModelUnavailableError。
 *
 * 测试与回放不走这里，直接向 triageRunner 注入假模型。
 */
import { dirname } from "node:path";
import type { RunnerDatabase } from "../../db/database.ts";
import { getPiSupervisor } from "../../db/repositories/pi.ts";
import { installPiProviderSecretOverride } from "../../security/secrets/piProviderRuntime.ts";
import { loadSmokeRuntime, resolveDefaultRepoRoot } from "../../spikes/piSmokeSupport.ts";
import { positiveInteger } from "../../util/values.ts";
import { createPiModelRuntime, selectedCredentialSource } from "../runtime/piModelRuntime.ts";
import { resolveModelFor } from "../runtime/modelPolicy.ts";
import { TriageModelUnavailableError, type TriageModel } from "./triageRunner.ts";

export type PiTriageModelOptions = {
  /** 覆盖分拣模型；默认用 `pi.model_policy` 的 triage（回落到对话模型） */
  pick?: () => { model_provider: string; model_id: string } | null;
  maxTokens?: number;
  timeoutMs?: number;
  cwd?: string;
};

export function piTriageModelConfigured(db: RunnerDatabase, options: PiTriageModelOptions = {}): boolean {
  const target = options.pick?.() ?? policyTriageTarget(db);
  return Boolean(target?.model_provider && target.model_id);
}

export function createPiTriageModel(db: RunnerDatabase, options: PiTriageModelOptions = {}): TriageModel {
  return async (request) => {
    const agent = getPiSupervisor(db);
    const target = options.pick?.() ?? policyTriageTarget(db);
    if (!agent || !target?.model_provider || !target.model_id) throw new TriageModelUnavailableError("no PI model configured for inbox triage");
    const sdk = await loadSmokeRuntime(resolveDefaultRepoRoot(options.cwd));
    const { piRuntimePaths, resolvePiModel } = await import("../../http/pi/piRuntime.ts");
    request.signal.throwIfAborted();
    const paths = piRuntimePaths(db);
    const runtime = await createPiModelRuntime(sdk.pi, {
      database: db, authPath: paths.authPath, modelsPath: paths.modelsPath, refreshOnCreate: false, signal: request.signal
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
      signal: request.signal, maxTokens: options.maxTokens ?? 8192, reasoning: "low", toolChoice: "none", maxRetries: 1,
      timeoutMs: options.timeoutMs ?? 120_000
    });
    if (response.stopReason !== "stop") {
      const detail = (response as { errorMessage?: string }).errorMessage;
      throw new Error(`triage model stopped: ${response.stopReason}${detail ? ` (${detail.slice(0, 200)})` : ""}`);
    }
    const usage = response.usage;
    return {
      output: response.content.filter((part) => part.type === "text").map((part) => part.text).join(""),
      model: `${target.model_provider}/${target.model_id}`,
      inputTokens: usage ? positiveInteger(usage.input) + positiveInteger(usage.cacheRead) + positiveInteger(usage.cacheWrite) : undefined,
      outputTokens: usage?.output
    };
  };
}

function policyTriageTarget(db: RunnerDatabase): { model_provider: string; model_id: string } | null {
  const resolved = resolveModelFor(db, "triage");
  return resolved ? { model_provider: resolved.provider, model_id: resolved.model } : null;
}
