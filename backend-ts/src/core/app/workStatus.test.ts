import { test, expect } from "bun:test";
import { bench } from "../exam/bench.ts";
import { feedOf } from "./feed.ts";

test("R47 手机、桌宠共用实际工作阶段，空闲移除状态", async () => {
  const b = await bench();
  try {
    const { loop } = b.core;
    const labels = new Set<string>();
    for (const work of ["queued", "model", "tool"] as const) {
      loop.contextStatus = () => ({ generation: 1, state: "idle", work });
      labels.add(feedOf(b.core, 0).status.state_text ?? "");
    }
    for (const state of ["preparing", "rebuilding"] as const) {
      loop.contextStatus = () => ({ generation: 1, state, work: "model" });
      labels.add(feedOf(b.core, 0).status.state_text ?? "");
    }
    expect(labels.has("")).toBe(false);
    expect(labels.size).toBe(5);
    loop.contextStatus = () => ({ generation: 1, state: "idle", work: "idle" });
    expect(feedOf(b.core, 0).status.state_text).toBeUndefined();
  } finally { b.dispose(); }
});
