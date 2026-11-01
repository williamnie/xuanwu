// TD-8 L2：通用订阅登录路由。用真实的 Pi SDK ModelRuntime（凭据写玄武自己的 auth.json），
// 注册 SDK 假 provider（createFauxCore + createProvider），给它挂三种 OAuth 交互：链接、设备码、输入。
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { openDatabase } from "../../db/database.ts";
import { createDefaultRouter } from "../server.ts";
import { auditRows, call, cleanupTempRoots, credential, fakeProvider, fixture, gate, readAuth, tempRoots, waitAbortable, waitForStatus } from "./piOAuthProviderFlow.testFixture.ts";

afterEach(cleanupTempRoots);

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

  test("订阅登录的连接可测试、可取模型：未登录提示先登录，登录后返回 SDK 目录里的模型", async () => {
    const { router, linkGate } = await fixture();
    const before = await call(router, "POST", "/api/pi/provider-settings/fake-link/test-connection", { auth: "oauth" });
    expect(before.body).toMatchObject({ ok: false, auth: "oauth", error: "oauth_not_configured" });
    await call(router, "POST", "/api/pi/oauth/fake-link/login");
    linkGate.open();
    await waitForStatus(router, "fake-link", "authenticated");
    const tested = await call(router, "POST", "/api/pi/provider-settings/fake-link/test-connection", { auth: "oauth" });
    expect(tested.body).toMatchObject({ ok: true, auth: "oauth", status: "connected", models: ["fake-link-model"] });
    const models = await call(router, "POST", "/api/pi/provider-settings/fake-link/models", { auth: "oauth" });
    expect(models.body.models).toEqual(["fake-link-model"]);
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
