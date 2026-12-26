import { hasPrice, type Source, usageFrom } from "./usage.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Api, createAssistantMessageEventStream, type Model, type Usage } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { createCodexLoginService } from "../pi/runtime/codexLoginCredentials.ts";

export interface Used {
  input: number; cached: number; cacheWrite?: number; unsplit?: number; output: number; calls: number;
  source?: Source; provider?: string; model?: string; job?: string; issueId?: number; machine?: string;
  usd?: number | null;
}
export interface Brain {
  runtime: ModelRuntime;
  model: Model<Api>;
  thinking: "low" | "medium" | "high";
  /** 每次调用的用量。 */
  onUsage?: (used: Used) => void;
  /** 订阅额度已用完，等主人恢复使用。 */
  quotaPaused?(): boolean;
  /** 测试用：假装断线。 */
  online: boolean;
  failures: number;
}

/** 帮手每次接活时取一次，执行到一半不换。 */
export type BrainSource = Brain | (() => Brain);
export const brainOfTask = (source: BrainSource): Brain => typeof source === "function" ? source() : source;

/** 给一个 Pi 运行时装上记账和断线开关。 */
export function brainOf(runtime: ModelRuntime, model: Model<Api>, thinking: Brain["thinking"] = "low"): Brain {
  const brain: Brain = { runtime, model, thinking, online: true, failures: 0 };
  const original = runtime.streamSimple.bind(runtime);
  runtime.streamSimple = (target, context, options) => {
    if (!brain.online) {
      brain.failures++;
      const stream = createAssistantMessageEventStream();
      const usage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
      queueMicrotask(() => stream.push({ type: "error", reason: "error", error: {
        role: "assistant", content: [], api: target.api, provider: target.provider, model: target.id, usage, stopReason: "error", errorMessage: "模型连不上", timestamp: Date.now(),
      } }));
      return stream;
    }
    const from = usageFrom.getStore();
    const stream = original(target, context, options);
    void stream.result().then(message => brain.onUsage?.({
      source: "main", ...from, model: target.id, provider: target.provider,
      input: message.usage.input, cached: message.usage.cacheRead, cacheWrite: message.usage.cacheWrite, output: message.usage.output, calls: 1,
      usd: hasPrice(target.cost) || message.usage.cost.totalFromProvider ? message.usage.cost.total : null,
    }), () => undefined);
    return stream;
  };
  return brain;
}

/** 走 ChatGPT 登录，只读本机 Codex 的凭据，绝不刷新也绝不改它；过期了就报错。不会退到按量计费的接口。 */
export async function codexBrain(modelId: string, cacheDir: string, thinking: Brain["thinking"] = "low"): Promise<Brain> {
  const home = process.env.CODEX_HOME || join(homedir(), ".codex");
  const key = {};
  const login = createCodexLoginService({ role: "worker", binding: () => ({ home, managedHome: home, key }) });
  const runtime = await ModelRuntime.create({ credentials: login.readOnlyCredentials, modelsPath: null, modelsStorePath: join(cacheDir, "models.json") });
  const model = runtime.getModel("openai-codex", modelId);
  if (!model) throw new Error(`Pi 的 openai-codex 里没有 ${modelId}`);
  return brainOf(runtime, model, thinking);
}
