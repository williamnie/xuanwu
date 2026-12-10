// 主对话按天切：跨天且上下文够大才压缩；压缩失败不挡回合。
import { describe, expect, test } from "bun:test";
import { DAILY_COMPACT_MIN_TOKENS, compactIfNewDay } from "./dailyCompaction.ts";

function session(lastAt: Date, tokens: number, fail = false) {
  const calls: string[] = [];
  return {
    calls,
    messages: [{ timestamp: lastAt.getTime() - 60_000 }, { timestamp: lastAt.getTime() }, {}],
    getContextUsage: () => ({ tokens }),
    compact: async (instructions?: string) => {
      if (fail) throw new Error("Nothing to compact (session too small)");
      calls.push(instructions ?? "");
    }
  };
}

const now = new Date(2026, 11, 10, 9, 0);
const yesterday = new Date(2026, 11, 9, 23, 30);

describe("compactIfNewDay", () => {
  test("跨天且上下文够大：压缩一次", async () => {
    const target = session(yesterday, DAILY_COMPACT_MIN_TOKENS + 1);
    expect(await compactIfNewDay(target, now)).toBe(true);
    expect(target.calls).toHaveLength(1);
  });

  test("同一天、或上下文不大：不压缩", async () => {
    const sameDay = session(new Date(2026, 11, 10, 8, 0), 200_000);
    const small = session(yesterday, DAILY_COMPACT_MIN_TOKENS - 1);
    expect([await compactIfNewDay(sameDay, now), await compactIfNewDay(small, now)]).toEqual([false, false]);
    expect([...sameDay.calls, ...small.calls]).toEqual([]);
  });

  test("压缩失败不抛错", async () => {
    expect(await compactIfNewDay(session(yesterday, 100_000, true), now)).toBe(false);
  });
});
