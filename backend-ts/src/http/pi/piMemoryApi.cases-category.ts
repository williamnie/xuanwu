import { expect, test } from "bun:test";
import { createPiMemoryItem } from "../../db/repositories/pi.ts";
import { rememberInferredMemory } from "../../pi/memory/inferredMemory.ts";
import { createDefaultRouter } from "../server.ts";
import type { TestFixture } from "./piMemoryApi.testFixture.ts";

// TD-4 4.2：列表接口按 kind 推导 category，不加列。全部为构造数据。
export function registerMemoryCategoryCases(testScope: TestFixture) {
  const { BASE_URL, openFixtureDatabase } = testScope;
  test("memory list returns category derived from kind", async () => {
    const database = await openFixtureDatabase();
    createPiMemoryItem(database, { id: "pref", scope: "global", scope_id: "runner", kind: "user_preference", content: "x",
      authority: "user_explicit", source_type: "manual_settings" });
    createPiMemoryItem(database, { id: "flow", scope: "global", scope_id: "runner", kind: "workflow", content: "y",
      authority: "user_explicit", source_type: "manual_settings" });
    rememberInferredMemory(database, { source: "src-test", inboxChatID: 7, senders: [] },
      [{ text: "答应周五前发报告", kind: "commitment" }]);
    const response = await createDefaultRouter({ database }).handle(new Request(`${BASE_URL}/api/pi/memory`));
    expect(response.status).toBe(200);
    const items = await response.json() as Array<{ kind: string; category: string }>;
    expect(Object.fromEntries(items.map((item) => [item.kind, item.category])))
      .toEqual({ user_preference: "fact", workflow: "procedure", commitment: "episode" });
  });
}
