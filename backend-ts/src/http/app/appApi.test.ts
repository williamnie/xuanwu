import { describe, expect, test } from "bun:test";
import { createRouter } from "../router.ts";
import { registerAppRoutes } from "./appApi.ts";

describe("mobile app API", () => {
  test("GET /api/app/meta returns the contract handshake", async () => {
    const router = createRouter();
    registerAppRoutes(router, { now: () => new Date("2026-11-06T01:02:03Z") });
    const response = await router.handle(new Request("http://127.0.0.1:3008/api/app/meta"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      contract: "app.v1",
      supported_contracts: ["app.v1"],
      server_time: "2026-11-06T01:02:03.000Z"
    });
  });
});
