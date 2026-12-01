import { describe, expect, test } from "bun:test";
import { listPiActionEvents } from "../../db/repositories/pi.ts";
import { DEFAULT_SOUL, SOUL_MAX_CHARS } from "../../pi/soul/soul.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { createDefaultRouter } from "../server.ts";

const BASE_URL = "http://127.0.0.1:3008";
const openFixtureDatabase = useTestDatabase();

function call(router: ReturnType<typeof createDefaultRouter>, path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) {
  return router.handle(new Request(`${BASE_URL}${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { "content-type": "application/json", ...headers }
  }));
}

describe("Soul API (TD-7 第 8 节)", () => {
  test("serves the default template with compiled preview and triage hints before any save", async () => {
    const router = createDefaultRouter({ database: await openFixtureDatabase() });
    const response = await call(router, "/api/pi/soul");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      content: DEFAULT_SOUL(),
      revision: 0,
      is_default: true,
      max_chars: SOUL_MAX_CHARS,
      compiled: expect.stringContaining("- 名字：玄武"),
      triage_summary: "",
      triage_sections: [{ title: "关于我", found: true }, { title: "我在意的", found: true }],
      warnings: []
    });
  });

  test("saves with expected_revision, rejects stale writes with 409, and keeps the newer content", async () => {
    const database = await openFixtureDatabase();
    const router = createDefaultRouter({ database });
    const first = await call(router, "/api/pi/soul", "PUT", { content: "## 关于我\n- v1\n", expected_revision: 0 },
      { "x-runner-actor": "alice" });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({
      revision: 1, updated_by: "alice", is_default: false, triage_summary: "### 关于我\n- v1",
      warnings: ["没有找到二级标题“我在意的”，分拣读不到这一节"]
    });

    const second = await call(router, "/api/pi/soul", "PUT", { content: "## 关于我\n- v2\n", expected_revision: 1 });
    expect(second.status).toBe(200);
    const stale = await call(router, "/api/pi/soul", "PUT", { content: "## 关于我\n- stale\n", expected_revision: 1 });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ current_revision: 2, message: expect.stringContaining("soul revision conflict") });
    const fresh = await call(router, "/api/pi/soul", "PUT", { content: "x", expected_revision: 0 });
    expect(fresh.status).toBe(409);

    expect(await (await call(router, "/api/pi/soul")).json()).toMatchObject({ content: "## 关于我\n- v2\n", revision: 2 });
    // 审计不复制正文。
    const events = listPiActionEvents(database, {}).filter((event) => event.event_type === "pi_soul_updated");
    expect(events).toHaveLength(2);
    expect(JSON.stringify(events)).not.toContain("v2");
  });

  test("validates input and only lets the user write", async () => {
    const router = createDefaultRouter({ database: await openFixtureDatabase() });
    expect((await call(router, "/api/pi/soul", "PUT", { content: "x" })).status).toBe(400);
    expect((await call(router, "/api/pi/soul", "PUT", { content: 1, expected_revision: 0 })).status).toBe(400);
    expect((await call(router, "/api/pi/soul", "PUT", { content: "字".repeat(SOUL_MAX_CHARS + 1), expected_revision: 0 })).status).toBe(400);
    const managed = await call(router, "/api/pi/soul", "PUT", { content: "x", expected_revision: 0 },
      { "x-xuanwu-managed-execution": "1" });
    expect(managed.status).toBe(403);
    expect((await call(router, "/api/pi/soul/revert", "POST", { revision: 1, expected_revision: 0 },
      { "x-xuanwu-managed-execution": "1" })).status).toBe(403);
    expect(await (await call(router, "/api/pi/soul")).json()).toMatchObject({ revision: 0, is_default: true });
  });

  test("lists history, reverts to an old revision as a new revision, and exports Markdown", async () => {
    const router = createDefaultRouter({ database: await openFixtureDatabase() });
    await call(router, "/api/pi/soul", "PUT", { content: "## 它是谁\n- 名字：一号", expected_revision: 0 });
    await call(router, "/api/pi/soul", "PUT", { content: "## 它是谁\n- 名字：二号", expected_revision: 1 });

    const history = await (await call(router, "/api/pi/soul/history")).json() as { items: Array<{ revision: number; content: string }> };
    expect(history.items.map((item) => item.revision)).toEqual([2, 1]);

    expect((await call(router, "/api/pi/soul/revert", "POST", { revision: 9, expected_revision: 2 })).status).toBe(404);
    expect((await call(router, "/api/pi/soul/revert", "POST", { revision: 1, expected_revision: 1 })).status).toBe(409);
    const reverted = await call(router, "/api/pi/soul/revert", "POST", { revision: 1, expected_revision: 2 });
    expect(reverted.status).toBe(200);
    expect(await reverted.json()).toMatchObject({ revision: 3, content: "## 它是谁\n- 名字：一号" });
    const after = await (await call(router, "/api/pi/soul/history")).json() as { items: Array<{ revision: number; content: string }> };
    expect(after.items.map((item) => [item.revision, item.content])).toEqual([
      [3, "## 它是谁\n- 名字：一号"], [2, "## 它是谁\n- 名字：二号"], [1, "## 它是谁\n- 名字：一号"]
    ]);

    const exported = await call(router, "/api/pi/soul/export");
    expect(exported.headers.get("content-type")).toContain("text/markdown");
    expect(exported.headers.get("content-disposition")).toContain("soul-r3.md");
    expect(await exported.text()).toBe("## 它是谁\n- 名字：一号\n");
  });
});
