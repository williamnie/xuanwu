import { afterEach, expect, test } from "bun:test";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { createRouter } from "../router.ts";
import { createRequestHandler } from "../server.ts";
import { createDeviceToken, registerDeviceTokenRoutes } from "./deviceTokens.ts";

let db: RunnerDatabase;
afterEach(() => db?.close());

test("device secrets are hashed, scoped, individually revocable and never listed", async () => {
  db = await openDatabase({ dbPath: ":memory:" });
  const router = createRouter();
  registerDeviceTokenRoutes(router, db);
  router.get("/api/app/meta", () => Response.json({ ok: true }));
  router.get("/api/runs", () => Response.json({ privileged: true }));
  const handle = createRequestHandler(router, "master", { database: db });
  const first = createDeviceToken(db, "phone");
  const second = createDeviceToken(db, "tablet");
  const request = (path: string, token: string, method = "GET") => handle(new Request(`http://localhost${path}`, {
    method, headers: { authorization: `Bearer ${token}` }
  }));
  expect((await request("/api/app/meta", first.token)).status).toBe(200);
  for (const path of ["/api/runs", "/api/auth/devices", "/api/auth/token/rotate"]) {
    expect((await request(path, first.token)).status).toBe(403);
  }
  const listed = await (await request("/api/auth/devices", "master")).text();
  expect(listed).not.toContain(first.token);
  expect(listed).not.toContain("token_hash");
  expect(JSON.stringify(db.sqlite.query("select * from app_devices").all())).not.toContain(first.token);
  expect((await request(`/api/auth/devices/${first.device.id}`, "master", "DELETE")).status).toBe(200);
  expect((await request("/api/app/meta", first.token)).status).toBe(401);
  expect((await request("/api/app/meta", second.token)).status).toBe(200);
  expect((await request("/api/runs", "master")).status).toBe(200);
});

test("pairing QR URI encodes the origin and a separate device secret", async () => {
  db = await openDatabase({ dbPath: ":memory:" });
  const router = createRouter();
  registerDeviceTokenRoutes(router, db);
  const response = await router.handle(new Request("http://localhost/api/auth/devices", {
    method: "POST", body: JSON.stringify({ name: "Android", hub: "https://hub.example.ts.net" })
  }));
  expect(response.status).toBe(200);
  const body = await response.json() as { pairing_uri: string; token: string };
  const uri = new URL(body.pairing_uri);
  expect(uri.searchParams.get("hub")).toBe("https://hub.example.ts.net");
  expect(uri.searchParams.get("token")).toBe(body.token);
  expect(response.headers.get("cache-control")).toBe("no-store");
});
