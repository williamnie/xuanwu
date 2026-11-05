import { afterEach, describe, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { useTestDatabase } from "../../testing/harness.ts";
import type { SecretService } from "../../security/secrets/service.ts";
import { modelToCall } from "./piProviderModelCall.ts";
import { testProviderConnection } from "./piProviderSettingsApi.recordProviderConnectionAudit.ts";

// "测试连接"要真的调一次选中的模型：列出模型只能证明 API 连得通。全部为本地假服务。
const openDatabase = useTestDatabase("xuanwu-model-call-");
const servers: Array<ReturnType<typeof Bun.serve>> = [];
afterEach(() => { for (const server of servers.splice(0)) server.stop(true); });
const secrets = { resolve: () => "" } as unknown as SecretService;

function provider(handler: (path: string, body: Record<string, unknown>) => Response) {
  const calls: string[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      calls.push(`${request.method} ${path}`);
      const body = request.method === "POST" ? await request.json() as Record<string, unknown> : {};
      return handler(path, body);
    }
  });
  servers.push(server);
  return { base: `http://127.0.0.1:${server.port}/v1`, calls };
}

async function seedCodex(database: { path: string }) {
  const path = join(dirname(database.path), "pi-runtime", "agent", "auth.json");
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, JSON.stringify({ "openai-codex": { type: "oauth", access: "a", refresh: "r", expires: Date.now() + 3600_000, accountId: "acct" } }));
}

describe("测试连接真的调一次模型", () => {
  test("api key: a listed model the account cannot use fails the test, with the provider's reason; models are still returned", async () => {
    const database = await openDatabase();
    const fake = provider((path, body) => {
      if (path === "/v1/models") return Response.json({ data: [{ id: "gpt-5.4" }, { id: "gpt-6-astra" }] });
      if (path === "/v1/chat/completions" && body.model === "gpt-6-astra") return Response.json({ choices: [{ message: { content: "ok" } }] });
      return Response.json({ error: { message: "The 'gpt-5.4' model is not supported with key sk-test-secret-123" } }, { status: 400 });
    });
    const base = { api: "openai-completions", api_key: "sk-test-secret-123", base_url: fake.base };
    const bad = await testProviderConnection({ database, secrets }, "acme", { ...base, models: "gpt-5.4" });
    expect(bad).toMatchObject({ ok: false, status: "failed", error: "model_call_failed", models: ["gpt-5.4", "gpt-6-astra"] });
    expect(bad.message).toContain("能连上服务，但模型 gpt-5.4 调不通：HTTP 400：The 'gpt-5.4' model is not supported");
    expect(bad.message).not.toContain("sk-test-secret-123");
    const good = await testProviderConnection({ database, secrets }, "acme", { ...base, models: "gpt-6-astra" });
    expect(good).toMatchObject({ ok: true, model_call: { model: "gpt-6-astra" } });
    expect(good.message).toBe("连接成功，gpt-6-astra 回复正常（共 2 个模型可选）");
    expect(fake.calls).toContain("POST /v1/chat/completions");
    // 只列模型（没选模型）时不调用
    const listOnly = await testProviderConnection({ database, secrets }, "acme", base);
    expect(listOnly.ok).toBe(true);
    expect(listOnly.model_call).toBeUndefined();
  });

  test("responses and anthropic protocols use their own endpoints", async () => {
    const database = await openDatabase();
    const fake = provider((path) => path.endsWith("/models") ? Response.json({ data: [{ id: "m" }] }) : Response.json({ ok: true }));
    expect((await testProviderConnection({ database, secrets }, "r", { api: "openai-responses", api_key: "k1234567890", base_url: fake.base, models: "m" })).ok).toBe(true);
    expect((await testProviderConnection({ database, secrets }, "a", { api: "anthropic", api_key: "k1234567890", base_url: fake.base, models: "m" })).ok).toBe(true);
    expect(fake.calls).toEqual(expect.arrayContaining(["POST /v1/responses", "POST /v1/messages"]));
  });

  test("subscription login: the selected model is really called through the saved sign-in", async () => {
    const database = await openDatabase();
    await seedCodex(database);
    const discovery = async () => ["gpt-5.4", "gpt-6-astra"];
    const calls: string[] = [];
    const oauthModelCall = async (_db: unknown, providerId: string, modelId: string) => {
      calls.push(`${providerId}/${modelId}`);
      return modelId === "gpt-6-astra" ? { ok: true as const, latency_ms: 5 } : { ok: false as const, error: "model_call_failed", message: "not supported when using Codex with a ChatGPT account" };
    };
    const context = { database, secrets, piOpenAICodexModelDiscovery: discovery, oauthModelCall };
    const bad = await testProviderConnection(context, "openai-codex", { models: "gpt-5.4" });
    expect(bad).toMatchObject({ ok: false, error: "model_call_failed", models: ["gpt-5.4", "gpt-6-astra"] });
    expect(bad.message).toBe("能登录，但模型 gpt-5.4 调不通：not supported when using Codex with a ChatGPT account");
    expect((await testProviderConnection(context, "openai-codex", { models: "gpt-6-astra" })).ok).toBe(true);
    expect(calls).toEqual(["openai-codex/gpt-5.4", "openai-codex/gpt-6-astra"]);
  });

  test("model to call comes from the first entry of models", () => {
    expect(modelToCall({ models: " a, b" })).toBe("a");
    expect(modelToCall({ model: "x", models: "a" })).toBe("x");
    expect(modelToCall({})).toBe("");
  });
});
