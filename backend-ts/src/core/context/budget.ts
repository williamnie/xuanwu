import type { Api, Message, Model, SystemMessage, Tool, Usage } from "@earendil-works/pi-ai";
import { bound, type Counter } from "./tokens.ts";

/** 一次输入最多用这么多，窗口再大也不放开。 */
export const CAP = 80_000;
/** 至少给输出和协议留这么多。 */
export const RESERVE = 16_384;
/** 工作摘要连标题、说明在内的上限。 */
export const SUMMARY_MAX = 4_000;
/** 往前带的原文上限。这一回合自己的不算在内。 */
export const RECENT_MAX = 12_000;
const PROTOCOL = 1_024, LEAST_MARGIN = 2_000, SAMPLES = 50, ENOUGH = 5;

export interface Limits { /** 预留。 */ R: number; /** 到这里就不准发。 */ H: number; /** 到这里就在后台准备。 */ S: number; /** 整理完要回到这里以下。 */ target: number }

/** 窗口或输出上限说不清、留完就没地方了的，不猜，返回空。 */
export function limitsOf(model: Pick<Model<Api>, "contextWindow" | "maxTokens">, maxOutput?: number): Limits | undefined {
  const real = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;
  if (!real(model.contextWindow) || !real(model.maxTokens) || maxOutput !== undefined && !real(maxOutput)) return undefined;
  const R = Math.max(RESERVE, maxOutput === undefined ? 0 : maxOutput + PROTOCOL);
  const H = Math.min(CAP, model.contextWindow - R);
  return H > 0 ? { R, H, S: Math.floor(H * 0.8), target: Math.floor(H / 2) } : undefined;
}

type Part = { type: string; text?: string; thinking?: string; thinkingSignature?: string; name?: string; arguments?: unknown };
const EACH = 6;

function partSize(part: Part, counter: Counter): number {
  if (part.type === "text") return counter.text(part.text ?? "");
  if (part.type === "image") return counter.image;
  // 加密的思考会原样带回去，占的是解开以后的量。
  if (part.type === "thinking") return Math.max(counter.text(part.thinking ?? ""), Math.ceil((part.thinkingSignature?.length ?? 0) / 4));
  if (part.type === "toolCall") return 12 + counter.text(part.name ?? "") + counter.text(JSON.stringify(part.arguments ?? {}));
  return counter.text(JSON.stringify(part));
}

export const contentSize = (content: string | readonly Part[] | undefined, counter = bound): number =>
  typeof content === "string" ? counter.text(content) : (content ?? []).reduce((sum, part) => sum + partSize(part, counter), 0);

export const toolSize = (tools: readonly Tool[] = [], counter = bound): number =>
  tools.reduce((sum, tool) => sum + 12 + counter.text(tool.name) + counter.text(tool.description) + counter.text(JSON.stringify(tool.parameters)), 0);

export interface Size { system: number; tools: number; messages: number; total: number }

/** 量的是真正要发出去的那一份，每样只算一次。 */
export function sizeOf(messages: readonly Message[], counter = bound): Size {
  const size: Size = { system: 0, tools: 0, messages: 0, total: 0 };
  for (const message of messages) {
    if (message.role === "system") {
      const { content, sections, toolsAdded, toolsRemoved } = message as SystemMessage;
      size.system += EACH + contentSize(content as string, counter) + Object.entries(sections ?? {}).reduce((sum, [name, text]) => sum + counter.text(name) + counter.text(text ?? ""), 0);
      size.tools += toolSize(toolsAdded, counter) + (toolsRemoved ?? []).reduce((sum, tool) => sum + 4 + counter.text(tool.name), 0);
    } else size.messages += EACH + contentSize(message.content as string, counter) + (message.role === "toolResult" ? 8 + counter.text(message.toolName) : 0);
  }
  size.total = size.system + size.tools + size.messages;
  return size;
}

/** 三项互斥，缓存读写也占窗口。没有回执就是不知道，不是零。 */
export function inputOf(usage: Pick<Usage, "input" | "cacheRead" | "cacheWrite"> | undefined): number | undefined {
  const sum = usage ? usage.input + usage.cacheRead + usage.cacheWrite : 0;
  return Number.isFinite(sum) && sum > 0 ? sum : undefined;
}

/** 按服务商回执看估得准不准。只记低估了多少，不记内容。换了模型各算各的。 */
export class Calibration {
  private readonly low = new Map<string, number[]>();
  note(model: string, estimated: number, actual: number | undefined): void {
    if (actual === undefined || !(estimated > 0)) return;
    const list = this.low.get(model) ?? [];
    list.push(Math.max(0, actual - estimated));
    this.low.set(model, list.slice(-SAMPLES));
  }
  margin(model: string, estimated: number): number {
    const list = this.low.get(model) ?? [];
    const p95 = list.length ? [...list].sort((a, b) => a - b)[Math.ceil(list.length * 0.95) - 1] : 0;
    return Math.max(LEAST_MARGIN, p95, list.length < ENOUGH ? Math.ceil(estimated * 0.1) : 0);
  }
}

export type Verdict = "send" | "prepare" | "shrink";
/** 到 S 只准备，到 H 不准发。 */
export const verdictOf = (predicted: number, { S, H }: Limits): Verdict => predicted >= H ? "shrink" : predicted >= S ? "prepare" : "send";
