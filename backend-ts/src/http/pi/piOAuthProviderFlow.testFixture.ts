// piOAuthProviderFlow.test.ts 的夹具：真实 Pi SDK ModelRuntime + SDK 假 provider（链接、设备码、输入三种 OAuth 交互）。
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { createFauxCore, createProvider, type OAuthAuth, type OAuthCredential, type Provider, type ProviderAuthInteraction } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { createDefaultRouter } from "../server.ts";

export const BASE_URL = "http://127.0.0.1:3008";
export const tempRoots: string[] = [];

export async function cleanupTempRoots(): Promise<void> {
  while (tempRoots.length > 0) {
    const path = tempRoots.pop();
    if (path) await rm(path, { recursive: true, force: true });
  }
}

export type Gate = { promise: Promise<void>; open: () => void };
export function gate(): Gate {
  let open: () => void = () => {};
  const promise = new Promise<void>((resolve) => { open = resolve; });
  return { promise, open };
}

export function credential(tag: string): OAuthCredential {
  return { type: "oauth", access: `synthetic-access-${tag}`, refresh: `synthetic-renew-${tag}`, expires: Date.now() + 3_600_000 };
}

export function waitAbortable(gateValue: Gate, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason ?? new Error("aborted")), { once: true });
    gateValue.promise.then(resolve);
  });
}

export function fakeProvider(id: string, name: string, login?: OAuthAuth["login"]): Provider {
  const core = createFauxCore({ provider: id, models: [{ id: `${id}-model` }] });
  return createProvider({
    id,
    name,
    auth: login
      ? { oauth: { name: `${name} 订阅`, isSubscription: true, login, refresh: async (value) => value, toAuth: async (value) => ({ apiKey: value.access }) } }
      : { apiKey: { name: `${name} key`, resolve: async () => undefined } },
    models: core.models,
    api: { stream: core.stream, streamSimple: core.streamSimple }
  });
}

export type Fixture = {
  database: RunnerDatabase;
  router: ReturnType<typeof createDefaultRouter>;
  linkGate: Gate;
  deviceGate: Gate;
  inputLog: string[];
};

export async function fixture(options: { timeoutMs?: number } = {}): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-pi-oauth-provider-"));
  tempRoots.push(root);
  const database = await openDatabase({ stateDir: join(root, "state") });
  const linkGate = gate();
  const deviceGate = gate();
  const inputLog: string[] = [];
  const providers = [
    // 链接：给出授权链接，等本地回调（这里由测试打开 gate 模拟）
    fakeProvider("fake-link", "Fake Link", async (interaction: ProviderAuthInteraction) => {
      interaction.notify({ type: "auth_url", url: "https://login.fake.invalid/authorize?state=s1", instructions: "在浏览器里完成登录" });
      await waitAbortable(linkGate, interaction.signal);
      return credential("link");
    }),
    // 设备码：展示 user code，轮询到用户确认
    fakeProvider("fake-device", "Fake Device", async (interaction: ProviderAuthInteraction) => {
      interaction.notify({ type: "device_code", userCode: "WXYZ-1234", verificationUri: "https://device.fake.invalid", intervalSeconds: 5, expiresInSeconds: 600 });
      interaction.notify({ type: "progress", message: "等待确认" });
      await waitAbortable(deviceGate, interaction.signal);
      return credential("device");
    }),
    // 输入：先选登录方式，再粘贴授权码
    fakeProvider("fake-input", "Fake Input", async (interaction: ProviderAuthInteraction) => {
      const method = await interaction.prompt({
        type: "select",
        message: "选择登录方式",
        options: [{ id: "browser", label: "浏览器" }, { id: "paste", label: "粘贴授权码" }]
      });
      inputLog.push(`method:${method}`);
      const code = await interaction.prompt({ type: "manual_code", message: "粘贴授权码或回调 URL", placeholder: "code" });
      inputLog.push(`code:${code.length}`);
      if (code !== "synthetic-paste-code") throw new Error("bad code");
      return credential("input");
    }),
    fakeProvider("fake-key-only", "Fake Key Only")
  ];
  const router = createDefaultRouter({
    database,
    ...(options.timeoutMs !== undefined ? { piOAuthLoginTimeoutMs: options.timeoutMs } : {}),
    piOAuthRuntime: async (db) => {
      const agentDir = join(dirname(db.path), "pi-runtime", "agent");
      const runtime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: join(agentDir, "models.json"), refreshOnCreate: false });
      for (const provider of providers) runtime.registerNativeProvider(provider);
      return runtime;
    }
  });
  return { database, router, linkGate, deviceGate, inputLog };
}

export function authPath(database: RunnerDatabase): string {
  return join(dirname(database.path), "pi-runtime", "agent", "auth.json");
}

export async function readAuth(database: RunnerDatabase): Promise<Record<string, Record<string, unknown>>> {
  try {
    return JSON.parse(await readFile(authPath(database), "utf8"));
  } catch {
    return {};
  }
}

export async function call(router: Fixture["router"], method: string, path: string, body?: unknown) {
  const response = await router.handle(new Request(`${BASE_URL}${path}`, {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {})
  }));
  return { status: response.status, body: await response.json() as Record<string, any> };
}

export async function waitForStatus(router: Fixture["router"], provider: string, status: string) {
  for (let i = 0; i < 100; i += 1) {
    const { body } = await call(router, "GET", `/api/pi/oauth/${provider}/status`);
    if (body.status === status) return body;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${provider} status ${status}`);
}

export function auditRows(database: RunnerDatabase) {
  return database.sqlite.query<{ event_type: string; payload_json: string; result_json: string; error: string }, []>(
    "select event_type, payload_json, result_json, error from pi_action_events where event_type like 'provider_oauth_%' order by id"
  ).all();
}

