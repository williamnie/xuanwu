// TD-8 L2：通用订阅登录路由。用真实的 Pi SDK ModelRuntime（凭据写玄武自己的 auth.json），
// 注册 SDK 假 provider（createFauxCore + createProvider），给它挂三种 OAuth 交互：链接、设备码、输入。
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { createFauxCore, createProvider, type OAuthAuth, type OAuthCredential, type Provider, type ProviderAuthInteraction } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { createDefaultRouter } from "../server.ts";

const BASE_URL = "http://127.0.0.1:3008";
const tempRoots: string[] = [];

afterEach(async () => {
  while (tempRoots.length > 0) {
    const path = tempRoots.pop();
    if (path) await rm(path, { recursive: true, force: true });
  }
});

type Gate = { promise: Promise<void>; open: () => void };
function gate(): Gate {
  let open: () => void = () => {};
  const promise = new Promise<void>((resolve) => { open = resolve; });
  return { promise, open };
}

function credential(tag: string): OAuthCredential {
  return { type: "oauth", access: `synthetic-access-${tag}`, refresh: `synthetic-renew-${tag}`, expires: Date.now() + 3_600_000 };
}

function waitAbortable(gateValue: Gate, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason ?? new Error("aborted")), { once: true });
    gateValue.promise.then(resolve);
  });
}

function fakeProvider(id: string, name: string, login?: OAuthAuth["login"]): Provider {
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

type Fixture = {
  database: RunnerDatabase;
  router: ReturnType<typeof createDefaultRouter>;
  linkGate: Gate;
  deviceGate: Gate;
  inputLog: string[];
};

async function fixture(options: { timeoutMs?: number } = {}): Promise<Fixture> {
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

function authPath(database: RunnerDatabase): string {
  return join(dirname(database.path), "pi-runtime", "agent", "auth.json");
}

async function readAuth(database: RunnerDatabase): Promise<Record<string, Record<string, unknown>>> {
  try {
    return JSON.parse(await readFile(authPath(database), "utf8"));
  } catch {
    return {};
  }
}

async function call(router: Fixture["router"], method: string, path: string, body?: unknown) {
  const response = await router.handle(new Request(`${BASE_URL}${path}`, {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {})
  }));
  return { status: response.status, body: await response.json() as Record<string, any> };
}

async function waitForStatus(router: Fixture["router"], provider: string, status: string) {
  for (let i = 0; i < 100; i += 1) {
    const { body } = await call(router, "GET", `/api/pi/oauth/${provider}/status`);
    if (body.status === status) return body;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${provider} status ${status}`);
}

function auditRows(database: RunnerDatabase) {
  return database.sqlite.query<{ event_type: string; payload_json: string; result_json: string; error: string }, []>(
    "select event_type, payload_json, result_json, error from pi_action_events where event_type like 'provider_oauth_%' order by id"
  ).all();
}

describe("通用订阅登录 /api/pi/oauth/:provider/*", () => {
  test("只列出 SDK 报告支持 OAuth 的 provider；不支持的 400、不存在的 404", async () => {
    const { router } = await fixture();
    const { body } = await call(router, "GET", "/api/pi/oauth/providers");
    const ids = (body.providers as Array<{ id: string }>).map((item) => item.id);
    expect(ids).toEqual(expect.arrayContaining(["fake-link", "fake-device", "fake-input"]));
    expect(ids).not.toContain("fake-key-only");
    expect(body.providers.find((item: any) => item.id === "fake-link")).toMatchObject({ name: "Fake Link", oauth_name: "Fake Link 订阅", subscription: true, configured: false, status: "idle" });

    expect((await call(router, "POST", "/api/pi/oauth/fake-key-only/login")).status).toBe(400);
    expect((await call(router, "POST", "/api/pi/oauth/no-such-provider/login")).status).toBe(404);
    expect((await call(router, "GET", "/api/pi/oauth/no-such-provider/status")).status).toBe(404);
  });

  test("链接：start 返回授权链接，回调完成后凭据写进玄武的 auth.json", async () => {
    const { database, router, linkGate } = await fixture();
    const started = await call(router, "POST", "/api/pi/oauth/fake-link/login");
    expect(started.status).toBe(200);
    expect(started.body).toMatchObject({
      provider: "fake-link",
      provider_name: "Fake Link",
      status: "pending",
      configured: false,
      auth_url: "https://login.fake.invalid/authorize?state=s1",
      instructions: "在浏览器里完成登录",
      prompt: null,
      events: [{ type: "auth_url", url: "https://login.fake.invalid/authorize?state=s1" }]
    });
    expect(Date.parse(started.body.expires_at) - Date.parse(started.body.started_at)).toBe(10 * 60_000);

    linkGate.open();
    const done = await waitForStatus(router, "fake-link", "authenticated");
    expect(done).toMatchObject({ configured: true, message: "Fake Link OAuth 登录成功" });
    expect((await readAuth(database))["fake-link"]).toMatchObject({ type: "oauth", access: "synthetic-access-link" });
    expect(auditRows(database).map((row) => row.event_type)).toEqual([
      "provider_oauth_login_started",
      "provider_oauth_authorization_ready",
      "provider_oauth_configured"
    ]);
    expect(JSON.stringify(auditRows(database))).not.toContain("synthetic-access");

    const loggedOut = await call(router, "POST", "/api/pi/oauth/fake-link/logout");
    expect(loggedOut.body).toMatchObject({ configured: false, status: "idle" });
    expect((await readAuth(database))["fake-link"]).toBeUndefined();
  });

  test("设备码：start 返回 user code 与验证地址，确认后登录完成", async () => {
    const { database, router, deviceGate } = await fixture();
    const started = await call(router, "POST", "/api/pi/oauth/fake-device/login");
    expect(started.body.status).toBe("pending");
    expect(started.body.auth_url).toBe("");
    expect(started.body.events[0]).toEqual({ type: "device_code", userCode: "WXYZ-1234", verificationUri: "https://device.fake.invalid", intervalSeconds: 5, expiresInSeconds: 600 });
    const progressed = await call(router, "GET", "/api/pi/oauth/fake-device/status");
    expect(progressed.body.events.map((event: { type: string }) => event.type)).toEqual(["device_code", "progress"]);

    deviceGate.open();
    await waitForStatus(router, "fake-device", "authenticated");
    expect((await readAuth(database))["fake-device"]).toMatchObject({ type: "oauth", access: "synthetic-access-device" });
  });

  test("输入：select 与授权码经 respond 交给 SDK，输入内容不进响应、审计和日志", async () => {
    const logs: string[] = [];
    const logger = spyOn(console, "info").mockImplementation((...args) => { logs.push(args.join(" ")); });
    try {
      const { database, router, inputLog } = await fixture();
      const started = await call(router, "POST", "/api/pi/oauth/fake-input/login");
      expect(started.body.prompt).toMatchObject({ type: "select", message: "选择登录方式", options: [{ id: "browser" }, { id: "paste" }] });
      const selectId = started.body.prompt.id as number;

      expect((await call(router, "POST", "/api/pi/oauth/fake-input/respond", { prompt_id: selectId, value: "nope" })).status).toBe(400);
      const afterSelect = await call(router, "POST", "/api/pi/oauth/fake-input/respond", { prompt_id: selectId, value: "paste" });
      expect(afterSelect.status).toBe(200);
      const codePrompt = afterSelect.body.prompt ?? (await call(router, "GET", "/api/pi/oauth/fake-input/status")).body.prompt;
      expect(codePrompt).toMatchObject({ type: "manual_code", message: "粘贴授权码或回调 URL", placeholder: "code" });
      expect(codePrompt.id).not.toBe(selectId);

      // 过期的 prompt id、缺字段都拒绝
      expect((await call(router, "POST", "/api/pi/oauth/fake-input/respond", { prompt_id: selectId, value: "paste" })).status).toBe(409);
      expect((await call(router, "POST", "/api/pi/oauth/fake-input/respond", { prompt_id: codePrompt.id })).status).toBe(400);

      const answered = await call(router, "POST", "/api/pi/oauth/fake-input/respond", { prompt_id: codePrompt.id, value: "synthetic-paste-code" });
      expect(JSON.stringify(answered.body)).not.toContain("synthetic-paste-code");
      const done = await waitForStatus(router, "fake-input", "authenticated");
      expect(done.prompt).toBeNull();
      expect(inputLog).toEqual(["method:paste", `code:${"synthetic-paste-code".length}`]);
      expect((await readAuth(database))["fake-input"]).toMatchObject({ type: "oauth", access: "synthetic-access-input" });

      const everything = JSON.stringify({ rows: auditRows(database), logs, done });
      expect(everything).not.toContain("synthetic-paste-code");
      expect(everything).not.toContain("synthetic-access-input");
      expect(auditRows(database).filter((row) => row.event_type === "provider_oauth_prompt_answered")).toHaveLength(2);
    } finally {
      logger.mockRestore();
    }
  });

  test("同一 provider 只有一个进行中的登录：再次 start 取消上一个", async () => {
    const { database, router } = await fixture();
    const first = await call(router, "POST", "/api/pi/oauth/fake-input/login");
    const second = await call(router, "POST", "/api/pi/oauth/fake-input/login");
    expect(second.body.status).toBe("pending");
    expect(second.body.started_at).not.toBe(undefined);
    expect(second.body.prompt.id).not.toBe(first.body.prompt.id);
    expect((await call(router, "POST", "/api/pi/oauth/fake-input/respond", { prompt_id: first.body.prompt.id, value: "paste" })).status).toBe(409);
    expect(auditRows(database)).toEqual(expect.arrayContaining([
      expect.objectContaining({ event_type: "provider_oauth_cancelled", error: "oauth_login_restarted" })
    ]));
    await call(router, "POST", "/api/pi/oauth/fake-input/logout");
  });

  test("登录会话过期：挂起的输入被撤掉，状态可重试", async () => {
    const { router } = await fixture({ timeoutMs: 20 });
    const started = await call(router, "POST", "/api/pi/oauth/fake-input/login");
    expect(started.body.prompt?.type).toBe("select");
    const status = await waitForStatus(router, "fake-input", "error");
    expect(status).toMatchObject({ error: "oauth_login_timeout", message: "Fake Input OAuth 登录已超时，请重新生成登录地址", prompt: null });
  });

  test("旧路由 openai-codex 是同一路由的别名：带旧字段，不带 interactive 时 select 自动选默认项", async () => {
    const root = await mkdtemp(join(tmpdir(), "xuanwu-pi-oauth-alias-"));
    tempRoots.push(root);
    const database = await openDatabase({ stateDir: join(root, "state") });
    const selects: string[] = [];
    const codexGate = gate();
    const codex = fakeProvider("openai-codex", "OpenAI (fake)", async (interaction) => {
      selects.push(await interaction.prompt({ type: "select", message: "method", options: [{ id: "browser", label: "Browser" }, { id: "device_code", label: "Device" }] }));
      interaction.notify({ type: "auth_url", url: "https://auth.openai.com/oauth/authorize?state=alias" });
      await waitAbortable(codexGate, interaction.signal);
      return credential("codex");
    });
    const router = createDefaultRouter({
      database,
      piOAuthRuntime: async (db) => {
        const agentDir = join(dirname(db.path), "pi-runtime", "agent");
        const runtime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: join(agentDir, "models.json"), refreshOnCreate: false });
        runtime.registerNativeProvider(codex);
        return runtime;
      }
    });

    const legacy = await call(router, "POST", "/api/pi/oauth/openai-codex/login", {});
    expect(selects).toEqual(["browser"]);
    expect(legacy.body).toMatchObject({ provider: "openai-codex", status: "pending", pi_oauth: { configured: false, status: "pending" }, credential_source: "stored" });
    expect(new URL(legacy.body.auth_url).searchParams.get("originator")).toBe("pi-agent");

    const interactive = await call(router, "POST", "/api/pi/oauth/openai-codex/login", { interactive: true });
    expect(interactive.body.prompt).toMatchObject({ type: "select" });
    await call(router, "POST", "/api/pi/oauth/openai-codex/respond", { prompt_id: interactive.body.prompt.id, value: "device_code" });
    expect(selects).toEqual(["browser", "device_code"]);
    codexGate.open();
    await waitForStatus(router, "openai-codex", "authenticated");
    expect((await readAuth(database))["openai-codex"]).toMatchObject({ type: "oauth", access: "synthetic-access-codex" });
  });
});
