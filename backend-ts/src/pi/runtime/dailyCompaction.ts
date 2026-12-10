/**
 * 主对话按天切：新的一天主人第一次说话前，先把之前的对话压成摘要再接着聊。
 * 手机那条会话（xuanwu-mobile）从不换新，不切的话每次请求都带着前几天已经聊完的事。
 * 前一天的细节靠摘要和记忆找回；最近约 2 万 token 原文仍保留（压缩设置的 keepRecentTokens）。
 * 压缩失败（会话太小、预算用完、模型出错）不挡这一回合。
 */
import { dayKey } from "../../usage/helpers.ts";

/** 上下文小于这个数不值得切（固定提示词和工具就占约 3 万）。 */
export const DAILY_COMPACT_MIN_TOKENS = 45_000;

const DAILY_COMPACT_INSTRUCTIONS = "这是按天切分：主人开始了新的一天。把之前的对话压成摘要，保留还没做完的事、答应过的事、主人的偏好和决定、以后可能要查的结论；已经结束的闲聊和过程细节略去。";

type CompactableSession = {
  messages: ReadonlyArray<{ timestamp?: unknown }>;
  getContextUsage(): { tokens?: number | null } | undefined;
  compact(customInstructions?: string): Promise<unknown>;
};

export async function compactIfNewDay(session: CompactableSession, now = new Date()): Promise<boolean> {
  const last = lastTimestamp(session.messages);
  if (last === undefined || dayKey(new Date(last)) === dayKey(now)) return false;
  const tokens = session.getContextUsage()?.tokens ?? 0;
  if (!tokens || tokens < DAILY_COMPACT_MIN_TOKENS) return false;
  try {
    await session.compact(DAILY_COMPACT_INSTRUCTIONS);
    return true;
  } catch (error) {
    console.warn("[pi] daily compaction skipped:", error instanceof Error ? error.message : error);
    return false;
  }
}

function lastTimestamp(messages: ReadonlyArray<{ timestamp?: unknown }>): number | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const value = messages[index]?.timestamp;
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  }
  return undefined;
}
