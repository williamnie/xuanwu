import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { listPiActionEvents } from "../../db/repositories/pi/actions.ts";
import { getSourcePlugin } from "../../db/repositories/sourcePlugins.ts";
import { PluginLoginSessions } from "../../integrations/sourcePlugins/pluginLogin.ts";
import { ToolInstaller } from "../../integrations/toolInstall/toolInstaller.ts";
import { SourcePluginRuntime } from "../../integrations/sourcePlugins/sourcePluginRuntime.ts";
import { SLEEP_FOREVER, waitFor, withPluginEnv, writeFakePlugin, type PluginTestEnv } from "../../integrations/sourcePlugins/sourcePluginTestSupport.ts";
import { createSecretService } from "../../security/secrets/service.ts";
import { createRouter } from "../router.ts";
import { registerSourcePluginRoutes } from "./sourcePluginsApi.ts";

// TD-2 / TD-5 第 4 节：来源插件设置接口。全部为构造数据和假插件。
const SECRET_VALUE = "tok-very-secret-123";
const SETTINGS = [
  { key: "DEMO_SELF", label: "本人 ID", type: "text", role: "self_id" },
  { key: "DEMO_KINDS", label: "监听范围", type: "multi", options: ["direct", "group"], default: ["direct"] },
  { key: "DEMO_TOKEN", label: "令牌", type: "secret" }
];

async function withApi(run: (ctx: { env: PluginTestEnv; call: Call; runtime: SourcePluginRuntime; resolve: (ref: string) => string }) => Promise<void>): Promise<void> {
  await withPluginEnv(async (env) => {
    const dir = writeFakePlugin(env.pluginsDir, "demo", SLEEP_FOREVER, { mode: "stream" }, {
      description: "演示插件",
      settings: SETTINGS,
      requires: [{ bin: "bun" }],
      auth: {
        type: "custom",
        check: { executable: "bun", args: ["check.ts"] },
        login: { executable: "bun", args: ["login.ts"] }
      }
    });
    writeFileSync(join(dir, "check.ts"), `console.log(process.env.HOME ? "logged in as demo" : "x"); process.exit(0);`);
    writeFileSync(join(dir, "login.ts"), `console.log("open https://login.example.test/device and enter code ABCD-1234"); setTimeout(() => process.exit(0), 200);`);
    const secrets = createSecretService({ stateDir: join(env.root, "secrets"), backend: "file" });
    const runtime = new SourcePluginRuntime({
      db: env.db, roots: [{ dir: env.pluginsDir, origin: "local" }], outboxIntervalMs: 0, log: () => {},
      resolveSecret: (ref) => secrets.resolve(ref), login: new PluginLoginSessions({ firstOutputWaitMs: 2000 })
    });
    const router = createRouter();
    registerSourcePluginRoutes(router, { database: env.db, runtime, secrets: () => secrets });
    const call: Call = async (method, path, body, headers = {}) => {
      const response = await router.handle(new Request(`http://local${path}`, {
        method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body)
      }));
      const text = await response.text();
      return { status: response.status, text, body: text ? JSON.parse(text) : null };
    };
    try {
      await run({ env, call, runtime, resolve: (ref) => secrets.resolve(ref) });
    } finally {
      await runtime.stop();
    }
  });
}

type Call = (method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; text: string; body: any }>;

test("list shows catalog plugins before install; install creates a disabled instance with defaults", async () => {
  await withApi(async ({ call }) => {
    const before = await call("GET", "/api/source-plugins");
    expect(before.status).toBe(200);
    const listed = before.body.plugins.find((plugin: { id: string }) => plugin.id === "demo");
    expect(listed).toMatchObject({ name: "fake demo", origin: "local", installed: false, enabled: false, mode: "stream" });
    expect(listed.auth).toEqual({ check: true, login: true });
    expect(listed.health.state).toBe("disabled");
    // secret 字段在结构里没有 default，只给 configured。
    expect(listed.settings.find((setting: { key: string }) => setting.key === "DEMO_TOKEN")).not.toHaveProperty("default");
    expect(listed.secrets).toEqual({ DEMO_TOKEN: { configured: false } });

    const installed = await call("POST", "/api/source-plugins/demo/install", {});
    expect(installed.status).toBe(200);
    expect(installed.body).toMatchObject({ installed: true, enabled: false, values: { DEMO_KINDS: ["direct"] } });
    expect((await call("POST", "/api/source-plugins/demo/install", {})).status).toBe(409);
    expect((await call("POST", "/api/source-plugins/nope/install", {})).status).toBe(404);
  });
});

test("secret settings are write-only: stored as a secret:// ref, never echoed back", async () => {
  await withApi(async ({ env, call, resolve }) => {
    await call("POST", "/api/source-plugins/demo/install", {});
    const saved = await call("PUT", "/api/source-plugins/demo/settings", {
      values: { DEMO_SELF: "me-1", DEMO_KINDS: ["direct", "group"] }, secrets: { DEMO_TOKEN: SECRET_VALUE }
    });
    expect(saved.status).toBe(200);
    expect(saved.body.restart_required).toBe(false);
    expect(saved.body.plugin.values).toEqual({ DEMO_SELF: "me-1", DEMO_KINDS: ["direct", "group"] });
    expect(saved.body.plugin.secrets).toEqual({ DEMO_TOKEN: { configured: true } });
    expect(saved.text).not.toContain(SECRET_VALUE);
    expect(saved.text).not.toContain("secret://");
    const listed = await call("GET", "/api/source-plugins");
    expect(listed.text).not.toContain(SECRET_VALUE);
    expect(listed.text).not.toContain("secret://");

    const record = getSourcePlugin(env.db, "demo")!;
    expect(record.secret_refs.DEMO_TOKEN).toStartWith("secret://");
    expect(resolve(record.secret_refs.DEMO_TOKEN!)).toBe(SECRET_VALUE);
    expect(JSON.stringify(record.settings)).not.toContain(SECRET_VALUE);

    // 留空保留当前凭据。
    const kept = await call("PUT", "/api/source-plugins/demo/settings", { values: { DEMO_SELF: "me-2" }, secrets: { DEMO_TOKEN: "" } });
    expect(kept.body.plugin.secrets.DEMO_TOKEN.configured).toBe(true);
    expect(getSourcePlugin(env.db, "demo")!.secret_refs.DEMO_TOKEN).toBe(record.secret_refs.DEMO_TOKEN);

    const audits = listPiActionEvents(env.db).filter((event) => event.event_type.startsWith("source_plugin."));
    expect(audits.map((event) => event.event_type)).toContain("source_plugin.settings_changed");
    expect(JSON.stringify(audits)).not.toContain(SECRET_VALUE);
  });
});

test("invalid settings and non-user writers are rejected", async () => {
  await withApi(async ({ call }) => {
    await call("POST", "/api/source-plugins/demo/install", {});
    expect((await call("PUT", "/api/source-plugins/demo/settings", { values: { DEMO_KINDS: ["bogus"] } })).status).toBe(400);
    expect((await call("PUT", "/api/source-plugins/demo/settings", { values: { NOPE: "x" } })).status).toBe(400);
    expect((await call("PUT", "/api/source-plugins/demo/settings", { secrets: { DEMO_SELF: "x" } })).status).toBe(400);
    expect((await call("PUT", "/api/source-plugins/demo/settings", { values: { DEMO_TOKEN: "x" } })).status).toBe(400);
    const managed = { "x-xuanwu-managed-execution": "1" };
    for (const action of ["recover-direct-peer", "retry-gap"]) {
      expect((await call("POST", `/api/source-plugins/dingtalk/${action}`, {}, managed)).status).toBe(403);
    }
    expect((await call("POST", "/api/source-plugins/demo/enable", {}, managed)).status).toBe(403);
    expect((await call("PUT", "/api/source-plugins/demo/settings", { values: { DEMO_SELF: "x" } }, managed)).status).toBe(403);
    expect((await call("POST", "/api/source-plugins/demo/login", {}, managed)).status).toBe(403);
    expect((await call("POST", "/api/source-plugins/Bad%20Id/enable", {})).status).toBe(400);
  });
});

test("enable / settings-change restart hint / restart / disable", async () => {
  await withApi(async ({ env, call, runtime }) => {
    await call("POST", "/api/source-plugins/demo/install", {});
    expect((await call("POST", "/api/source-plugins/demo/restart", {})).status).toBe(409);
    const enabled = await call("POST", "/api/source-plugins/demo/enable", {});
    expect(enabled.status).toBe(200);
    expect(enabled.body).toMatchObject({ enabled: true, running: true });
    await waitFor(() => runtime.supervisor("demo")?.snapshot().running === true, 5000, "stream running");

    const saved = await call("PUT", "/api/source-plugins/demo/settings", { values: { DEMO_SELF: "me" } });
    expect(saved.body.restart_required).toBe(true);
    const restarted = await call("POST", "/api/source-plugins/demo/restart", {});
    expect(restarted.status).toBe(200);
    expect(restarted.body.running).toBe(true);

    const disabled = await call("POST", "/api/source-plugins/demo/disable", {});
    expect(disabled.body).toMatchObject({ enabled: false, running: false });
    expect(disabled.body.health.state).toBe("disabled");
    const events = listPiActionEvents(env.db).map((event) => event.event_type);
    for (const type of ["source_plugin.installed", "source_plugin.enabled", "source_plugin.restarted", "source_plugin.disabled"]) {
      expect(events).toContain(type);
    }
  });
});

test("checks report requirements and auth; login returns redacted first output and progress", async () => {
  await withApi(async ({ env, call }) => {
    const checks = await call("GET", "/api/source-plugins/demo/checks");
    expect(checks.body).toEqual({ requires_missing: [], auth: { status: "authorized", detail: "logged in as demo" }, updates: [] });

    const login = await call("POST", "/api/source-plugins/demo/login", {});
    expect(login.status).toBe(200);
    expect(login.body.login.output).toContain("ABCD-1234");
    expect(login.body.login.output).toContain("https://login.example.test/device");
    let progress = await call("GET", "/api/source-plugins/demo/login");
    for (let i = 0; i < 100 && progress.body.login.state === "running"; i += 1) {
      await Bun.sleep(20);
      progress = await call("GET", "/api/source-plugins/demo/login");
    }
    expect(progress.body.login).toMatchObject({ state: "succeeded", exit_code: 0 });
    expect(listPiActionEvents(env.db).map((event) => event.event_type)).toContain("source_plugin.login_started");
  });
});

test("cli updates: checks report a newer version; upgrade runs in the background, restarts the plugin and is audited", async () => {
  await withPluginEnv(async (env) => {
    const dir = writeFakePlugin(env.pluginsDir, "clidemo", SLEEP_FOREVER, { mode: "stream" }, {
      requires: [{
        bin: "bun", check: { executable: "bun", args: ["ver.ts"] },
        update: { npm: "fake-cli", self: { executable: "bun", args: ["up.ts"] } }
      }]
    });
    const versionFile = join(dir, "version.txt");
    writeFileSync(versionFile, "1.0.69");
    writeFileSync(join(dir, "ver.ts"), `console.log("fake-cli version v" + require("node:fs").readFileSync(${JSON.stringify(versionFile)}, "utf8"));`);
    writeFileSync(join(dir, "up.ts"), `require("node:fs").writeFileSync(${JSON.stringify(versionFile)}, "1.0.70"); console.log("upgraded to 1.0.70");`);
    const logs: Array<Record<string, unknown>> = [];
    const runtime = new SourcePluginRuntime({
      db: env.db, roots: [{ dir: env.pluginsDir, origin: "local" }], outboxIntervalMs: 0, log: (event) => logs.push(event),
      cliUpdates: { fetchLatest: async () => "1.0.70", resolveBin: () => "/home/u/.local/bin/fake-cli", intervalMs: 0 }
    });
    const router = createRouter();
    registerSourcePluginRoutes(router, { database: env.db, runtime });
    const call = async (method: string, path: string, body?: unknown) => {
      const response = await router.handle(new Request(`http://local${path}`, {
        method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body)
      }));
      return { status: response.status, body: await response.json() as any };
    };
    try {
      expect((await call("POST", "/api/source-plugins/clidemo/install")).status).toBe(200);
      expect((await call("POST", "/api/source-plugins/clidemo/enable")).status).toBe(200);
      const checks = await call("GET", "/api/source-plugins/clidemo/checks");
      expect(checks.body.updates).toEqual([expect.objectContaining({ bin: "bun", current: "1.0.69", latest: "1.0.70", available: true, method: "self" })]);
      const listed = (await call("GET", "/api/source-plugins")).body.plugins.find((item: any) => item.id === "clidemo");
      expect(listed.requires[0].update).toMatchObject({ available: true, latest: "1.0.70" });

      // 新版本提醒：没配联系渠道时不投递，但不报错。
      await runtime.cliUpdates.checkAll({ notify: true });
      expect(logs.some((event) => event.event === "source_plugins.cli_update_notified")).toBe(false);

      expect((await call("POST", "/api/source-plugins/clidemo/cli-upgrade", { bin: "nope" })).status).toBe(400);
      const pid = runtime.supervisor("clidemo")!.snapshot().pid;
      const started = await call("POST", "/api/source-plugins/clidemo/cli-upgrade", { bin: "bun" });
      expect(started.status).toBe(200);
      expect(started.body.upgrade).toMatchObject({ state: "running", method: "self", from: "1.0.69" });
      await runtime.cliUpdates.settle();
      const progress = await call("GET", "/api/source-plugins/clidemo/cli-upgrade?bin=bun");
      expect(progress.body.upgrade).toMatchObject({ state: "succeeded", from: "1.0.69", to: "1.0.70" });
      expect(progress.body.upgrade.output).toContain("upgraded to 1.0.70");
      await waitFor(() => (runtime.supervisor("clidemo")?.snapshot().pid ?? 0) > 0 && runtime.supervisor("clidemo")!.snapshot().pid !== pid, 5000, "plugin restart");
      const events = listPiActionEvents(env.db, {}).map((event) => event.event_type);
      expect(events).toEqual(expect.arrayContaining(["source_plugin.cli_upgrade_started", "source_plugin.cli_upgraded", "source_plugin.restarted"]));
    } finally {
      await runtime.cliUpdates.settle();
      await runtime.stop();
    }
  });
});

test("cli install: works before the plugin is installed, only runs declared programs, and is audited", async () => {
  await withPluginEnv(async (env) => {
    writeFakePlugin(env.pluginsDir, "toolneeded", SLEEP_FOREVER, { mode: "stream" }, {
      requires: [{ bin: "bun", check: { executable: "bun", args: ["--version"] }, install: { script: "https://example.test/install.sh" } }]
    });
    const commands: string[][] = [];
    const installer = new ToolInstaller({ download: async () => "#!/bin/sh\n", run: async (argv) => { commands.push(argv); return { status: 0, output: "installed" }; } });
    const runtime = new SourcePluginRuntime({ db: env.db, roots: [{ dir: env.pluginsDir, origin: "local" }], outboxIntervalMs: 0, log: () => {}, cliInstalls: installer });
    const router = createRouter();
    registerSourcePluginRoutes(router, { database: env.db, runtime });
    const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
      const response = await router.handle(new Request(`http://local${path}`, {
        method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body)
      }));
      return { status: response.status, body: await response.json() as any };
    };
    const path = "/api/source-plugins/toolneeded/cli-install";
    const listed = (await call("GET", "/api/source-plugins")).body.plugins.find((item: any) => item.id === "toolneeded");
    expect(listed).toMatchObject({ installed: false, requires: [{ bin: "bun", install: "ready", installed: true }] });
    expect((await call("POST", path, { bin: "curl" })).status).toBe(400);
    expect((await call("POST", path, { bin: "bun" }, { "x-xuanwu-managed-execution": "1" })).status).toBe(403);
    expect(commands).toEqual([]);

    expect((await call("POST", path, { bin: "bun" })).body.install).toMatchObject({ bin: "bun", state: "running" });
    await installer.settle();
    expect((await call("GET", `${path}?bin=bun`)).body.install).toMatchObject({ state: "succeeded", version: Bun.version });
    expect(commands).toHaveLength(1);
    const events = listPiActionEvents(env.db, {}).map((event) => event.event_type);
    expect(events).toEqual(expect.arrayContaining(["source_plugin.cli_install_started", "source_plugin.cli_installed"]));
    await runtime.stop();
  });
});
