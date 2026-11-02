import { afterEach, describe, expect, test } from "bun:test";
import { readFile,  } from "node:fs/promises";
import { dirname, join } from "node:path";
import { buildConfig } from "../../config/env.ts";
import { type RunnerDatabase } from "../../db/database.ts";
import type { ExecutorProvider } from "../../providers/types.ts";
import { projectLoopMaxParallelProjects, setProjectLoopMaxParallelProjects } from "../../runner/projectLoopManager.ts";
import { createDefaultRouter } from "../server.ts";
import { useTestDatabase } from "../../testing/harness.ts";

const BASE_URL = "http://127.0.0.1:3008";
const openFixtureDatabase = useTestDatabase();

afterEach(() => setProjectLoopMaxParallelProjects(1));

describe("Runner settings API", () => {
  test("saves and applies the global project concurrency setting", async () => {
    const database = await openFixtureDatabase();
    const config = buildConfig({ dbPath: database.path, stateDir: dirname(database.path) });
    const router = createDefaultRouter({ config, database });

    const empty = await router.handle(new Request(`${BASE_URL}/api/runner/settings`));
    expect(empty.status).toBe(200);
    expect(await empty.json()).toMatchObject({
      max_parallel_projects: 1,
      min_parallel_projects: 1,
      max_parallel_projects_limit: 8
    });

    const saved = await request(router, { max_parallel_projects: 3 });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ max_parallel_projects: 3 });
    expect(config.runner.maxParallelProjects).toBe(3);
    expect(projectLoopMaxParallelProjects()).toBe(3);

    const raw = JSON.parse(await readFile(localSettingsPath(database), "utf8"));
    expect(raw.runner).toEqual({ maxParallelProjects: 3 });
  });

  test("rejects invalid concurrency values", async () => {
    const database = await openFixtureDatabase();
    const config = buildConfig({ dbPath: database.path, stateDir: dirname(database.path) });
    const response = await request(createDefaultRouter({ config, database }), { max_parallel_projects: 0 });
    expect(response.status).toBe(400);
    expect(config.runner.maxParallelProjects).toBe(1);
  });

  test("saves Codex server selection and restarts idle Codex transport", async () => {
    const database = await openFixtureDatabase();
    let stopped = 0;
    const config = buildConfig({ dbPath: database.path, stateDir: dirname(database.path) });
    const router = createDefaultRouter({
      config,
      database,
      providers: { codex: fakeCodexProvider(async () => { stopped += 1; }) }
    });

    const saved = await request(router, {
      codex_app_command: "/Applications/Codex.app/Contents/Resources/codex",
      codex_cli_command: "codex",
      codex_server_mode: "app",
      max_parallel_projects: 2
    });

    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({
      codex_app_command: "/Applications/Codex.app/Contents/Resources/codex app-server --listen stdio://",
      codex_cli_command: "codex app-server --listen stdio://",
      codex_effective_command: "/Applications/Codex.app/Contents/Resources/codex app-server --listen stdio://",
      codex_server_mode: "app",
      runtime_apply: { codexTransport: "restarted" }
    });
    expect(stopped).toBe(1);
    expect(config.codexServer.mode).toBe("app");
    expect(config.providers.codex?.command).toBe("/Applications/Codex.app/Contents/Resources/codex app-server --listen stdio://");
    expect(config.providers.codex?.env).toMatchObject({ BROWSER_USE_AVAILABLE_BACKENDS: "chrome,iab" });

    const raw = JSON.parse(await readFile(localSettingsPath(database), "utf8"));
    expect(raw.providers.codex).toEqual({
      appCommand: "/Applications/Codex.app/Contents/Resources/codex app-server --listen stdio://",
      cliCommand: "codex app-server --listen stdio://",
      serverMode: "app"
    });
  });

  test("saves the Claude mode for the next start and reports that a restart is required", async () => {
    const database = await openFixtureDatabase();
    const config = buildConfig({ dbPath: database.path, stateDir: dirname(database.path) });
    const router = createDefaultRouter({ config, database });
    expect(await (await router.handle(new Request(`${BASE_URL}/api/runner/settings`))).json()).toMatchObject({
      claude_mode: "sdk", claude_mode_active: "sdk", claude_mode_restart_required: false
    });

    const saved = await request(router, { claude_mode: "herdr" });
    expect(await saved.json()).toMatchObject({
      claude_mode: "herdr", claude_mode_active: "sdk", claude_mode_restart_required: true,
      runtime_apply: { claudeMode: "restart_required" }
    });
    expect(config.providers.claude?.mode).toBe("sdk");
    const raw = JSON.parse(await readFile(localSettingsPath(database), "utf8"));
    expect(raw.providers.claude).toEqual({ mode: "herdr" });
    // 下次启动按保存的模式加载，并强制 herdr 需要的本地 CLI 登录。
    const { loadConfig } = await import("../../config/env.ts");
    const reloaded = loadConfig([], { XUANWU_STATE_DIR: dirname(database.path), XUANWU_CLAUDE_AUTH_MODE: "environment" });
    expect(reloaded.providers.claude).toMatchObject({ mode: "herdr", authMode: "local-cli" });

    expect((await request(router, { claude_mode: "tmux" })).status).toBe(400);
  });
});

function request(router: ReturnType<typeof createDefaultRouter>, body: Record<string, unknown>) {
  return router.handle(new Request(`${BASE_URL}/api/runner/settings`, {
    method: "PUT",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" }
  }));
}

function localSettingsPath(database: RunnerDatabase): string {
  return join(dirname(database.path), "runner-settings.local.json");
}

function fakeCodexProvider(stop: () => Promise<void>): ExecutorProvider {
  return {
    capabilities: ["issue_execution"],
    id: "codex",
    run: async () => ({ runId: "codex:fake" }),
    stop
  };
}
