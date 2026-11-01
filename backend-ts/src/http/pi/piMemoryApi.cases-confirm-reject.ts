import { expect, test } from "bun:test";
import { createPiMemoryItem, getPiMemoryItem, listPiMemoryHistory } from "../../db/repositories/pi.ts";
import { rememberInferredMemory } from "../../pi/memory/inferredMemory.ts";
import { createDefaultRouter } from "../server.ts";
import type { TestFixture } from "./piMemoryApi.testFixture.ts";

// TD-4 第 7、9 节：推断记忆确认 / 否决接口与受管记忆保护。全部为构造数据。
const SEGMENT = { source: "src-test", inboxChatID: 7, senders: [] };

export function registerMemoryConfirmRejectCases(testScope: TestFixture) {
  const { BASE_URL, openFixtureDatabase, request } = testScope;

  test("confirm upgrades inferred memory to user_explicit with optional edited content", async () => {
    const database = await openFixtureDatabase();
    const router = createDefaultRouter({ database });
    const item = rememberInferredMemory(database, SEGMENT, [{ text: "答应周五前发报告", kind: "commitment" }]).written[0]!;
    const response = await request(router, `/api/pi/memory/${item.id}/confirm`, "POST", { content: "答应周四前发报告", expected_revision: item.revision });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: item.id, authority: "user_explicit", authorized_by: "manual_settings",
      content: "答应周四前发报告", revision: item.revision + 1 });
    expect(listPiMemoryHistory(database, item.id).map((entry) => entry.operation)).toEqual(["create", "confirm"]);
    const again = await request(router, `/api/pi/memory/${item.id}/confirm`, "POST", {});
    expect(again.status).toBe(400);
    expect((await request(router, "/api/pi/memory/missing/confirm", "POST", {})).status).toBe(404);
    expect((await request(router, `/api/pi/memory/${item.id}/confirm`, "POST", { authority: "evidence_backed" })).status).toBe(400);
  });

  test("reject disables the inferred memory and the same key is not written again", async () => {
    const database = await openFixtureDatabase();
    const router = createDefaultRouter({ database });
    const item = rememberInferredMemory(database, SEGMENT, [{ text: "答应周五前发报告", kind: "commitment" }]).written[0]!;
    const response = await request(router, `/api/pi/memory/${item.id}/reject`, "POST", {});
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: item.id, disabled: 1, authority: "source_inferred" });
    const replay = rememberInferredMemory(database, SEGMENT, [{ text: "答应周五前发报告", kind: "commitment" }]);
    expect(replay.written).toEqual([]);
    expect(getPiMemoryItem(database, item.id)!.disabled).toBe(1);
  });

  test("editing inferred memory without confirming keeps source_inferred and records history", async () => {
    const database = await openFixtureDatabase();
    const router = createDefaultRouter({ database });
    const item = rememberInferredMemory(database, SEGMENT, [{ text: "答应周五前发报告", kind: "commitment" }]).written[0]!;
    const response = await request(router, `/api/pi/memory/${item.id}`, "PATCH", { content: "答应下周一前发报告" });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ authority: "source_inferred", content: "答应下周一前发报告", revision: item.revision + 1 });
    expect((await request(router, `/api/pi/memory/${item.id}`, "PATCH", { authority: "user_explicit", content: "x" })).status).toBe(400);
  });

  test("list filters inferred memory pending review", async () => {
    const database = await openFixtureDatabase();
    const router = createDefaultRouter({ database });
    createPiMemoryItem(database, { id: "pref", scope: "global", scope_id: "runner", kind: "user_preference", content: "x",
      authority: "user_explicit", source_type: "manual_settings" });
    const [pending, rejected] = rememberInferredMemory(database, SEGMENT, [
      { text: "答应周五前发报告", kind: "commitment" }, { text: "约好下周开会", kind: "episode" }
    ]).written;
    await request(router, `/api/pi/memory/${rejected!.id}/reject`, "POST", {});
    const ids = async (query: string) => (await (await router.handle(new Request(`${BASE_URL}/api/pi/memory${query}`))).json() as Array<{ id: string }>)
      .map((item) => item.id).sort();
    expect(await ids("?authority=source_inferred")).toEqual([pending!.id, rejected!.id].sort());
    expect(await ids("?authority=source_inferred&status=pending_review")).toEqual([pending!.id]);
    expect(await ids("?status=pending_review")).toEqual([pending!.id]);
  });

  test("retired review queue routes stay 410", async () => {
    const database = await openFixtureDatabase();
    const router = createDefaultRouter({ database });
    for (const path of ["/api/pi/memory/candidates", "/api/pi/memory/x/approve", "/api/pi/memory/x/promote"]) {
      expect((await request(router, path, "POST", {})).status).toBe(410);
    }
  });

  test("managed memory cannot be edited, disabled, pinned, forgotten or deleted through the memory API", async () => {
    const database = await openFixtureDatabase();
    const router = createDefaultRouter({ database });
    const managed = createPiMemoryItem(database, { id: "rule-mem", scope: "global", scope_id: "runner", kind: "workflow",
      content: "构建失败自动重试一次", memory_key: "autonomy.rule.r1", authority: "user_explicit", source_type: "autonomy_rule",
      source_id: "r1", managed_by: "autonomy_rule" }, { managedBy: "autonomy_rule" });
    const attempts: Array<[string, string, Record<string, unknown>]> = [
      [`/api/pi/memory/${managed.id}`, "PATCH", { content: "构建失败不要重试" }],
      [`/api/pi/memory/${managed.id}/disable`, "POST", {}],
      [`/api/pi/memory/${managed.id}/pin`, "POST", {}],
      [`/api/pi/memory/${managed.id}/forget`, "POST", {}],
      [`/api/pi/memory/${managed.id}`, "DELETE", {}],
      [`/api/pi/memory/${managed.id}/confirm`, "POST", {}],
      [`/api/pi/memory/${managed.id}/reject`, "POST", {}]
    ];
    for (const [path, method, body] of attempts) expect((await request(router, path, method, body)).status).toBe(400);
    expect(getPiMemoryItem(database, managed.id)).toEqual(managed);
  });
}
