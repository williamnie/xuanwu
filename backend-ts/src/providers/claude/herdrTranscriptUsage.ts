import { closeSync, openSync, readSync, statSync } from "node:fs";
import type { RunCost } from "../../domain/run/contracts.ts";
import { providerEventSourceRef, providerRunCost } from "../runEvents.ts";
import type { SessionRef } from "../types.ts";
import { positiveInteger as tokens } from "../../util/values.ts";

/** 一个模型在这一轮里用了多少。input 不含缓存。 */
export interface TurnModelUsage { model: string; input: number; cached: number; cacheWrite: number; output: number }

/** 单轮最多读取的 transcript 增量；超出时只统计已读部分并标记为不完整。 */
const MAX_TURN_BYTES = 64 * 1024 * 1024;

export function transcriptSize(path: string | undefined): number {
  if (!path) return 0;
  try { return statSync(path).size; } catch { return 0; }
}

/**
 * 原生 TUI 没有 result 事件；按 transcript 中本轮新增的 assistant 消息汇总 token。
 * 同一条消息按内容块拆成多行且都带 usage，按 message.id 去重并取最后一行。
 */
export function transcriptTurnUsage(path: string | undefined, offset: number, session: SessionRef): { cost: RunCost; metadata: { model: string; cache_write_tokens: number; usage_scope: string; usage_by_model?: string } } | undefined {
  if (!path) return undefined;
  let text = "";
  try {
    const size = statSync(path).size;
    if (size <= offset) return undefined;
    const length = Math.min(size - offset, MAX_TURN_BYTES);
    const buffer = Buffer.alloc(length);
    const fd = openSync(path, "r");
    try { readSync(fd, buffer, 0, length, offset); } finally { closeSync(fd); }
    text = buffer.toString("utf8");
  } catch {
    return undefined;
  }
  const messages = new Map<string, { model: string; usage: Record<string, unknown> }>();
  for (const line of text.split("\n")) {
    if (!line.includes("\"usage\"")) continue;
    let record: Record<string, any>;
    try { record = JSON.parse(line); } catch { continue; }
    const message = record?.message;
    if (record?.type !== "assistant" || !message?.usage || typeof message.usage !== "object") continue;
    messages.set(String(message.id || record.uuid || messages.size), { model: typeof message.model === "string" ? message.model : "", usage: message.usage });
  }
  if (messages.size === 0) return undefined;
  // 一轮里可能换过模型，各家价钱不同，分开记。
  const models = new Map<string, TurnModelUsage>();
  for (const { model, usage } of messages.values()) {
    const one = models.get(model) ?? { model, input: 0, cached: 0, cacheWrite: 0, output: 0 };
    one.input += tokens(usage.input_tokens);
    one.cached += tokens(usage.cache_read_input_tokens);
    one.cacheWrite += tokens(usage.cache_creation_input_tokens);
    one.output += tokens(usage.output_tokens);
    models.set(model, one);
  }
  // 程序自己补的消息（<synthetic>）没用 token，不算一个模型。
  const used = [...models.values()].filter(one => one.input + one.cached + one.cacheWrite + one.output > 0);
  const sum = (key: "input" | "cached" | "cacheWrite" | "output") => used.reduce((total, one) => total + one[key], 0);
  const cached = sum("cached"), creation = sum("cacheWrite"), output = sum("output");
  const input = sum("input") + cached + creation;
  const cost = providerRunCost({
    amountMicros: null,
    currency: "",
    sourceRef: providerEventSourceRef("claude", "herdr/transcript_usage", session),
    usage: { cached_input_tokens: cached, input_tokens: input, output_tokens: output, reasoning_output_tokens: null, total_tokens: input + output }
  });
  return cost && { cost, metadata: { usage_scope: "attempt", model: used.map(one => one.model).filter(Boolean).join(","), cache_write_tokens: creation, ...(used.length > 1 ? { usage_by_model: JSON.stringify(used) } : {}) } };
}
