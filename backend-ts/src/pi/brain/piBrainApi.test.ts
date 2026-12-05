// R6.3：账本只读接口。全部为构造数据。
import { expect, test } from "bun:test";
import { createRouter } from "../../http/router.ts";
import { registerPiBrainRoutes } from "../../http/pi/piBrainApi.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { recordBrainEvent } from "./brainLedger.ts";

const openDatabase = useTestDatabase("xuanwu-brain-api-");

test("GET /api/pi/brain/events 按来源和时间读账本", async () => {
  const db = await openDatabase();
  recordBrainEvent(db, { origin: "weapon", kind: "skill_used", subjectRef: "skill:playwright", title: "用了技能 playwright" });
  recordBrainEvent(db, { origin: "brief", kind: "brief_generated", title: "早报已生成" });
  recordBrainEvent(db, { origin: "weapon", kind: "mcp_used", title: "很早以前", now: new Date(Date.now() - 48 * 3600_000) });
  const router = createRouter();
  registerPiBrainRoutes(router, { database: db });
  const response = await router.handle(new Request("http://localhost/api/pi/brain/events?origin=weapon&hours=24"));
  expect(response.status).toBe(200);
  const body = await response.json() as { events: Array<{ subject_ref: string }> };
  expect(body.events.map((event) => event.subject_ref)).toEqual(["skill:playwright"]);
});

test("GET/PUT /api/pi/brain/settings：只剩 world_digest，旧的 inbox_review 与非法值、托管执行者被拒", async () => {
  const db = await openDatabase();
  const router = createRouter();
  registerPiBrainRoutes(router, { database: db });
  const put = (body: unknown, headers: Record<string, string> = {}) => router.handle(new Request("http://localhost/api/pi/brain/settings", {
    method: "PUT", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body)
  }));
  expect(await (await router.handle(new Request("http://localhost/api/pi/brain/settings"))).json()).toEqual({ world_digest: "on" });
  const off = await put({ world_digest: "off" });
  expect(off.status).toBe(200);
  expect(await off.json()).toEqual({ world_digest: "off" });
  expect((await put({ inbox_review: "shadow" })).status).toBe(400);
  expect((await put({ world_digest: "maybe" })).status).toBe(400);
  expect((await put({ world_digest: "on" }, { "x-xuanwu-managed-execution": "1" })).status).toBe(403);
});
