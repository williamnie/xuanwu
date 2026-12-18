import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildConfig } from "../../config/env.ts";
import { openDatabase } from "../../db/database.ts";
import { createIssue } from "../../db/repositories/issueCreate.ts";
import { createIssueRun } from "../../db/repositories/issueRuns.ts";
import { createProject } from "../../db/repositories/projects.ts";
import { createProviderRegistry, type ProviderFactory } from "../../providers/core/registry.ts";
import { asProviderId, type ExecutorProvider } from "../../providers/types.ts";
import { qoderFactory } from "../../providers/qoder/factory.ts";
import { createFakeQoderSdkFacade } from "../../providers/qoder/sdkFacade.ts";
import type { QoderRuntimeProbe } from "../../providers/qoder/runtime.ts";
import { HerdrInstall } from "../../providers/claude/herdrInstall.ts";
import { createRouter } from "../router.ts";
import { createDefaultRouter } from "../server.ts";
import { registerCodeAgentsRoutes } from "./codeAgentsApi.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";

const trackDatabase = useDatabaseCleanup();

const roots: string[] = [];
const BASE_URL = "http://127.0.0.1/api/code-agents";

afterEach(async () => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("Code Agents API", () => {
  test("discovers, disables, persists and re-enables a managed code agent", async () => {
    const root = await mkdtemp(join(tmpdir(), "xuanwu-code-agents-"));
    roots.push(root);
    const stateDir = join(root, "state");
    const database = await openDatabase({ stateDir }).then(trackDatabase);
    let installed = true;
    const config = buildConfig({ stateDir, dbPath: database.path });
    const registry = createProviderRegistry();
    registry.registerFactory(codexFactory(() => installed));
    await registry.startConfigured(config.providers);
    const providers = registry.readyProviders();
    const router = createDefaultRouter({ config, database, providers, providersRegistry: registry });

    const initial = await request(router, BASE_URL);
    expect(initial.status).toBe(200);
    expect(await initial.json()).toMatchObject({
      agents: [{ id: "codex", enabled: true, state: "ready", submittable: true }],
      available_ids: ["codex"]
    });

    const disabled = await request(router, `${BASE_URL}/codex`, "PATCH", { enabled: false });
    expect(disabled.status).toBe(200);
    expect(await disabled.json()).toMatchObject({
      agents: [{ id: "codex", enabled: false, state: "disabled", submittable: false }],
      available_ids: []
    });
    expect(providers.codex).toBeUndefined();
    expect(JSON.parse(await readFile(join(stateDir, "runner-settings.local.json"), "utf8"))).toMatchObject({
      providers: { codex: { enabled: false } }
    });

    installed = false;
    const unavailable = await request(router, `${BASE_URL}/codex`, "PATCH", { enabled: true });
    expect(await unavailable.json()).toMatchObject({
      agents: [{ id: "codex", enabled: true, state: "not_ready", submittable: false }]
    });
    expect(providers.codex).toBeUndefined();

    installed = true;
    const discovered = await request(router, `${BASE_URL}/discover`, "POST", {});
    expect(await discovered.json()).toMatchObject({
      agents: [{ id: "codex", enabled: true, state: "ready", submittable: true }],
      available_ids: ["codex"]
    });
    expect(providers.codex).toBeDefined();
  });

  test("rejects unknown agents and non-boolean enabled values", async () => {
    const root = await mkdtemp(join(tmpdir(), "xuanwu-code-agents-invalid-"));
    roots.push(root);
    const stateDir = join(root, "state");
    const database = await openDatabase({ stateDir }).then(trackDatabase);
    const config = buildConfig({ stateDir, dbPath: database.path });
    const registry = createProviderRegistry();
    registry.registerFactory(codexFactory(() => true));
    await registry.startConfigured(config.providers);
    const router = createDefaultRouter({ config, database, providers: registry.readyProviders(), providersRegistry: registry });

    expect((await request(router, `${BASE_URL}/unknown`, "PATCH", { enabled: true })).status).toBe(404);
    expect((await request(router, `${BASE_URL}/codex`, "PATCH", { enabled: "yes" })).status).toBe(400);
  });

  test("lists Qoder as managed but not submittable when CLI or auth is missing", async () => {
    const root = await mkdtemp(join(tmpdir(), "xuanwu-code-agents-qoder-"));
    roots.push(root);
    const stateDir = join(root, "state");
    const database = await openDatabase({ stateDir }).then(trackDatabase);
    let ready = false;
    const config = buildConfig({ stateDir, dbPath: database.path });
    const registry = createProviderRegistry();
    registry.registerFactory(qoderFactory({
      facade: createFakeQoderSdkFacade([]).facade,
      runtimeProbe: () => qoderProbe(ready)
    }));
    await registry.startConfigured(config.providers);
    const providers = registry.readyProviders();
    const router = createDefaultRouter({ config, database, providers, providersRegistry: registry });

    const initial = await request(router, BASE_URL);
    expect(await initial.json()).toMatchObject({
      agents: [{
        id: "qoder",
        state: "not_ready",
        submittable: false,
        readiness_reason: "Qoder CLI/auth fixture is missing",
        runtime: {
          auth_configured: false,
          executable_ready: false,
          ready: false,
          platform_profile: {
            cli_version: "",
            protocol_status: "unavailable",
            sdk_version: "1.0.23"
          }
        }
      }],
      available_ids: []
    });
    expect(providers.qoder).toBeUndefined();

    ready = true;
    const discovered = await request(router, `${BASE_URL}/discover`, "POST", {});
    expect(await discovered.json()).toMatchObject({
      agents: [{ id: "qoder", state: "ready", submittable: true }],
      available_ids: ["qoder"]
    });
    expect(providers.qoder).toBeDefined();

    const disabled = await request(router, `${BASE_URL}/qoder`, "PATCH", { enabled: false });
    expect(await disabled.json()).toMatchObject({
      agents: [{ id: "qoder", enabled: false, state: "disabled", submittable: false }],
      available_ids: []
    });
    expect(JSON.parse(await readFile(join(stateDir, "runner-settings.local.json"), "utf8"))).toMatchObject({
      providers: { qoder: { enabled: false } }
    });
  });

  test("refuses to disable a Code Agent with an active Run", async () => {
    const root = await mkdtemp(join(tmpdir(), "xuanwu-code-agents-active-"));
    roots.push(root);
    const stateDir = join(root, "state");
    const database = await openDatabase({ stateDir }).then(trackDatabase);
    createProject(database, { cwd: root, id: "demo", name: "Demo", provider: "codex" });
    const issue = createIssue(database, { project_id: "demo", status: "in_progress", title: "Active" });
    createIssueRun(database, issue.id);
    const config = buildConfig({ stateDir, dbPath: database.path });
    const registry = createProviderRegistry();
    registry.registerFactory(codexFactory(() => true));
    await registry.startConfigured(config.providers);
    const providers = registry.readyProviders();
    const router = createDefaultRouter({ config, database, providers, providersRegistry: registry });

    const response = await request(router, `${BASE_URL}/codex`, "PATCH", { enabled: false });
    expect(response.status).toBe(409);
    expect(registry.describe(asProviderId("codex")).state).toBe("ready");
    expect(providers.codex).toBeDefined();
  });

  test("refuses to disable Qoder with an active Run", async () => {
    const root = await mkdtemp(join(tmpdir(), "xuanwu-code-agents-qoder-active-"));
    roots.push(root);
    const stateDir = join(root, "state");
    const database = await openDatabase({ stateDir }).then(trackDatabase);
    createProject(database, { cwd: root, id: "demo", name: "Demo", provider: "qoder" });
    const issue = createIssue(database, { project_id: "demo", status: "in_progress", title: "Active Qoder" });
    const run = createIssueRun(database, issue.id);
    database.sqlite.query("update issue_runs set provider='qoder' where id=?").run(run.id);
    const config = buildConfig({ stateDir, dbPath: database.path });
    const registry = createProviderRegistry();
    registry.registerFactory(qoderFactory({
      facade: createFakeQoderSdkFacade([]).facade,
      runtimeProbe: () => qoderProbe(true)
    }));
    await registry.startConfigured(config.providers);
    const providers = registry.readyProviders();
    const router = createDefaultRouter({ config, database, providers, providersRegistry: registry });

    const response = await request(router, `${BASE_URL}/qoder`, "PATCH", { enabled: false });
    expect(response.status).toBe(409);
    expect(registry.describe(asProviderId("qoder")).state).toBe("ready");
    expect(providers.qoder).toBeDefined();
  });
});

function qoderProbe(ready: boolean): QoderRuntimeProbe {
  const reason = ready ? undefined : "Qoder CLI/auth fixture is missing";
  return {
    installed: ready,
    ready,
    ...(reason ? { reason } : {}),
    status: {
      active_sessions: 0,
      api_key_configured: ready,
      auth_configured: ready,
      auth_mode: "pat-env",
      auth_source: ready ? "environment" : "none",
      executable_ready: ready,
      mode: "sdk",
      ready,
      ...(reason ? { reason } : {}),
      platform_profile: {
        cli_version: ready ? "1.1.23" : "",
        config_dir_scope: "default",
        protocol_status: ready ? "expected" : "unavailable",
        protocol_version: "1.2.0",
        sdk_ready: true,
        sdk_version: "1.0.23"
      },
      version: "1.0.23"
    }
  };
}

describe("Claude run mode", () => {
  test("switches Claude to herdr in place, persists it and refuses while Claude is busy", async () => {
    const root = await mkdtemp(join(tmpdir(), "xuanwu-claude-mode-"));
    roots.push(root);
    const stateDir = join(root, "state");
    const database = await openDatabase({ stateDir }).then(trackDatabase);
    const config = buildConfig({ stateDir, dbPath: database.path });
    let busy = false;
    const created: string[] = [];
    const registry = createProviderRegistry();
    registry.registerFactory({
      manifest: { id: asProviderId("claude"), displayName: "Claude", supportLevel: "preview", transports: ["sdk", "herdr"], capabilities: { issueExecution: true } },
      parseConfig: (raw) => ({ ...(raw as Record<string, unknown>) }),
      autoDetect: () => ({ installed: true, ready: true }),
      create: (raw) => {
        const mode = String((raw as { mode?: string }).mode);
        created.push(mode);
        return { id: "claude", capabilities: ["issue_execution"], run: async () => ({ runId: "r" }), stop: async () => {},
          runtimeStatus: () => ({ ready: true, mode, version: "", active_sessions: 0, api_key_configured: false,
            native_terminal: { mode: "herdr", persistent: true, sessions: busy ? [{ session_id: "s", pane_id: "p", cwd: "/", busy: true, adopted: false }] : [] } }) } as never;
      }
    });
    await registry.startConfigured(config.providers);
    const providers = registry.readyProviders();
    const router = createDefaultRouter({ config, database, providers, providersRegistry: registry });

    const switched = await request(router, `${BASE_URL}/claude/mode`, "PUT", { mode: "herdr" });
    expect(switched.status).toBe(200);
    expect(created).toEqual(["sdk", "herdr"]);
    expect(config.providers.claude).toMatchObject({ mode: "herdr", authMode: "local-cli" });
    expect(JSON.parse(await readFile(join(stateDir, "runner-settings.local.json"), "utf8")).providers.claude).toMatchObject({ mode: "herdr" });
    expect((await request(router, `${BASE_URL}/claude/mode`, "PUT", { mode: "tmux" })).status).toBe(400);
    busy = true;
    expect((await request(router, `${BASE_URL}/claude/mode`, "PUT", { mode: "sdk" })).status).toBe(409);
    expect(created).toEqual(["sdk", "herdr"]);
  });
});

function codexFactory(installed: () => boolean): ProviderFactory {
  const provider = {
    id: "codex",
    capabilities: ["issue_execution"],
    run: async () => ({ runId: "codex-run" }),
    stop: async () => {}
  } as ExecutorProvider;
  return {
    manifest: {
      id: asProviderId("codex"),
      displayName: "Codex",
      supportLevel: "tested",
      transports: ["stdio-json"],
      capabilities: { issueExecution: true }
    },
    parseConfig: (raw) => ({ ...(raw as Record<string, unknown>) }),
    autoDetect: () => ({ installed: installed(), ready: installed(), ...(installed() ? {} : { reason: "CLI not found" }) }),
    create: () => provider as never
  };
}

function request(router: ReturnType<typeof createDefaultRouter>, url: string, method = "GET", body?: unknown): Promise<Response> {
  return router.handle(new Request(url, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } })
  }));
}

test("herdr install: only a user request starts it, and a finished setup answers 409", async () => {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-herdr-install-"));
  roots.push(root);
  const database = await openDatabase({ stateDir: root }).then(trackDatabase);
  // herdr 已是可用版本：不需要安装，也不会真的去跑安装脚本。
  const herdrInstall = new HerdrInstall(async () => {}, { which: () => "/opt/bin/herdr", readVersion: () => "0.9.5" });
  const router = createRouter();
  registerCodeAgentsRoutes(router, {
    config: buildConfig({ stateDir: root, dbPath: database.path }), database, herdrInstall, providers: {}, providersRegistry: createProviderRegistry()
  });
  const url = `${BASE_URL}/claude/herdr-install`;
  expect(await (await router.handle(new Request(url))).json()).toEqual({ needed: false, install: null });
  expect((await router.handle(new Request(url, { method: "POST", headers: { "x-xuanwu-managed-execution": "1" } }))).status).toBe(403);
  expect((await router.handle(new Request(url, { method: "POST" }))).status).toBe(409);
});
