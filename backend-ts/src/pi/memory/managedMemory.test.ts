import { describe, expect, test } from "bun:test";
import { createPiMemoryItem, getPiMemoryItem, listPiMemoryHistory, listPiMemoryItems } from "../../db/repositories/pi.ts";
import { createPiMemoryTools, executePiMemoryRemember } from "./memoryTools.ts";
import { reflectionAuthorization } from "./memoryReflectionTools.ts";
import { openFixture } from "./memoryToolsTestFixtures.ts";

// TD-4 第 9 节：Pi 记忆工具与反思写入都改不了受管记忆。全部为构造数据。
const MANAGED = {
  id: "rule-mem", scope: "global", scope_id: "runner", kind: "workflow", content: "构建失败自动重试一次",
  memory_key: "autonomy.rule.r1", authority: "user_explicit", source_type: "autonomy_rule", source_id: "r1",
  managed_by: "autonomy_rule", authorized_by: "rule:r1", layer: "long_term"
} as const;

describe("managed memory rejects Pi tool and reflection writes", () => {
  test("Pi memory_remember with the managed key is rejected even with explicit user authorization", async () => {
    const { db, close } = await openFixture();
    try {
      const managed = createPiMemoryItem(db, MANAGED, { managedBy: "autonomy_rule" });
      const tool = createPiMemoryTools(db, { conversationID: "c1", projectID: "demo" }).find((item) => item.name === "memory_remember")!;
      for (const extra of [{}, { reenable: true }]) {
        const result = await tool.execute("t", { kind: "workflow", memory_key: MANAGED.memory_key, scope: "global",
          content: "构建失败不要重试", user_authorized: true, ...extra }, undefined, undefined, {} as never);
        expect(result.details).toEqual({ rejected: true, reason: "memory is managed by autonomy_rule; Pi cannot change it" });
      }
      expect(getPiMemoryItem(db, managed.id)).toEqual(managed);
      expect(listPiMemoryHistory(db, managed.id)).toHaveLength(1);
    } finally { await close(); }
  });

  test("reflection-sourced experience write and correction targeting the managed key are rejected", async () => {
    const { db, close } = await openFixture();
    try {
      const managed = createPiMemoryItem(db, MANAGED, { managedBy: "autonomy_rule" });
      const write = (authorizedScope: string, correction?: { expected_revision: number; disposition: "disable"; reason: string }) =>
        executePiMemoryRemember(db, { projectID: "demo", source: "pi_memory_reflection", conversationID: "pi-reflection-1-1",
          authorization: reflectionAuthorization(authorizedScope) }, { kind: "workflow", memory_key: MANAGED.memory_key,
          scope: "global", scope_id: "runner", confidence: "high", content: JSON.stringify({ applies_when: "x" }),
          ...(correction ? { correction } : {}) }) as Record<string, unknown>;
      // 真实反思授权只覆盖本项目，Action Gate 先拒绝全局写入。
      expect(write("demo")).toMatchObject({ status: "denied", decision: "deny" });
      // 即使授权覆盖了全局 scope，受管记忆拦截仍然拒绝。
      for (const correction of [undefined, { expected_revision: managed.revision, disposition: "disable" as const, reason: "反思认为过时" }]) {
        const result = write("runner", correction);
        expect(result.rejected).toBe(true);
        expect(String(result.reason)).toContain("managed by autonomy_rule");
      }
      expect(getPiMemoryItem(db, managed.id)).toEqual(managed);
      expect(listPiMemoryItems(db)).toHaveLength(1);
    } finally { await close(); }
  });
});
