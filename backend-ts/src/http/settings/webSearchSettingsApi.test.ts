import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDefaultRouter } from "../server.ts";
import { buildConfig } from "../../config/env.ts";
import { openDatabase } from "../../db/database.ts";
import { createSecretService } from "../../security/secrets/service.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
const track = useDatabaseCleanup();
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture() {
  const stateDir = await mkdtemp(join(tmpdir(), "web-search-"));
  roots.push(stateDir);
  const database = track(await openDatabase({ stateDir }));
  const router = createDefaultRouter({ database, config: buildConfig({ stateDir, dbPath: database.path }) });
  const request = (method: string, body?: unknown, suffix = "") => router.handle(new Request(`http://localhost/api/settings/web-search${suffix}`, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } })
  }));
  return { stateDir, request };
}
test("web search settings keep keys in vault and preserve omitted or empty keys", async () => {
  const f = await fixture();
  expect((await f.request("PUT", { enabled: true, provider: "tavily", api_key: "fixture-secret" })).status).toBe(200);
  for (const body of [{ endpoint: "https://example.com" }, { api_key: "" }]) {
    expect((await f.request("PUT", body)).status).toBe(200);
  }
  const response = await f.request("GET");
  expect(response.status).toBe(200);
  const text = await response.text();
  expect(JSON.parse(text)).toMatchObject({ enabled: true, provider: "tavily", api_key_configured: true });
  expect(text).not.toContain("fixture-secret");
  const raw = await readFile(join(f.stateDir, "runner-settings.local.json"), "utf8");
  expect(raw).not.toContain("fixture-secret");
  const ref = JSON.parse(raw).integrations.webSearch.apiKeyRef;
  expect(ref).toBe("secret://integrations/web-search/api-key");
  expect(createSecretService({ stateDir: f.stateDir }).resolve(ref)).toBe("fixture-secret");
  await f.request("PUT", { api_key: "rotated-secret" });
  expect(createSecretService({ stateDir: f.stateDir }).resolve(ref)).toBe("rotated-secret");
});
test("web search test endpoint returns result count and original provider error", async () => {
  const f = await fixture();
  let fail = false;
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(request) {
    expect(new URL(request.url).searchParams.get("q")).toBe("xuanwu");
    return fail ? new Response("provider quota 原文", { status: 429 }) : Response.json({ results: [{ title: "a", url: "https://example.com", content: "b" }] });
  } });
  try {
    expect((await f.request("PUT", { enabled: true, provider: "custom", endpoint: server.url.href })).status).toBe(200);
    expect(await (await f.request("POST", undefined, "/test")).json()).toEqual({ count: 1 });
    fail = true;
    const response = await f.request("POST", undefined, "/test");
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "provider quota 原文" });
  } finally { server.stop(true); }
});
test("web search settings reject invalid providers and endpoint protocols", async () => {
  const f = await fixture();
  expect((await f.request("PUT", { provider: "unknown" })).status).toBe(400);
  expect((await f.request("PUT", { provider: "custom", endpoint: "file:///etc/passwd" })).status).toBe(400);
  expect((await f.request("GET")).status).toBe(200);
});
