import { closeSync, openSync, readSync, statSync } from "node:fs";
import type { RunCost } from "../../domain/run/contracts.ts";
import { providerEventSourceRef, providerRunCost } from "../runEvents.ts";
import type { SessionRef } from "../types.ts";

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
export function transcriptTurnCost(path: string | undefined, offset: number, session: SessionRef): RunCost | undefined {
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
  const messages = new Map<string, Record<string, unknown>>();
  for (const line of text.split("\n")) {
    if (!line.includes("\"usage\"")) continue;
    let record: Record<string, any>;
    try { record = JSON.parse(line); } catch { continue; }
    const message = record?.message;
    if (record?.type !== "assistant" || !message?.usage || typeof message.usage !== "object") continue;
    messages.set(String(message.id || record.uuid || messages.size), message.usage);
  }
  if (messages.size === 0) return undefined;
  let uncached = 0, cached = 0, creation = 0, output = 0;
  for (const usage of messages.values()) {
    uncached += tokens(usage.input_tokens);
    cached += tokens(usage.cache_read_input_tokens);
    creation += tokens(usage.cache_creation_input_tokens);
    output += tokens(usage.output_tokens);
  }
  const input = uncached + cached + creation;
  return providerRunCost({
    amountMicros: null,
    currency: "",
    sourceRef: providerEventSourceRef("claude", "herdr/transcript_usage", session),
    usage: { cached_input_tokens: cached, input_tokens: input, output_tokens: output, reasoning_output_tokens: null, total_tokens: input + output }
  });
}

function tokens(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}
