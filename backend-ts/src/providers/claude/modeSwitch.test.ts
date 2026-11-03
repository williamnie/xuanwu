import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../config/env.ts";
import type { ProviderRegistry } from "../core/registry.ts";
import { nodeClaudeModeHandlers } from "../../nodes/nodeClaudeMode.ts";
import type { NodeAgent } from "../../nodes/agent.ts";
import { parseClaudeMode, switchClaudeMode } from "./modeSwitch.ts";

function fakeRegistry(busy = false) {
  const calls: Array<[boolean, string | undefined]> = [];
  const registry = {
    setEnabled: async (_id: string, enabled: boolean, config: { mode?: string }) => { calls.push([enabled, config.mode]); return { state: "ready" }; },
    describe: () => ({ state: "ready", instance: { runtimeStatus: () => ({ native_terminal: { sessions: [{ busy }] } }) } })
  } as unknown as ProviderRegistry;
  return { registry, calls };
}

function tempState() {
  const dir = mkdtempSync(join(tmpdir(), "xw-claude-mode-"));
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}

describe("Claude mode switching without environment variables or restarts", () => {
  test("persists the mode, forces local CLI login for herdr and rebuilds the provider in place", async () => {
    const state = tempState();
    const { registry, calls } = fakeRegistry();
    const config = { command: "claude", cwd: "/", env: {}, timeoutMs: 1000, mode: "sdk" as const, authMode: "environment" as const };
    await switchClaudeMode({ registry, config, stateDir: state.dir, mode: "herdr" });
    expect(calls).toEqual([[false, "herdr"], [true, "herdr"]]);
    expect(config).toMatchObject({ mode: "herdr", authMode: "local-cli" });
    expect(JSON.parse(readFileSync(join(state.dir, "runner-settings.local.json"), "utf8")).providers.claude).toEqual({ mode: "herdr" });
    // 下次启动按设置文件加载，即使环境里配了其他认证方式。
    expect(loadConfig([], { XUANWU_STATE_DIR: state.dir, XUANWU_CLAUDE_AUTH_MODE: "environment" }).providers.claude).toMatchObject({ mode: "herdr", authMode: "local-cli" });
    expect(() => parseClaudeMode("tmux")).toThrow();
    state.done();
  });

  test("nodes switch only when idle and re-announce their providers to the hub", async () => {
    const state = tempState();
    const config = { command: "claude", cwd: "/", env: {}, timeoutMs: 1000, mode: "sdk" as const };
    let refreshed = 0;
    const agent = (active: boolean) => ({ hasActiveRuns: () => active, refreshInfo: async () => { refreshed += 1; } }) as unknown as NodeAgent;
    const idle = fakeRegistry();
    const handler = nodeClaudeModeHandlers({ registry: idle.registry, config, stateDir: state.dir })["provider.claude_mode"]!;
    await expect(handler({ mode: "herdr" }, agent(true))).rejects.toThrow("运行中的任务");
    expect(await handler({ mode: "herdr" }, agent(false))).toMatchObject({ mode: "herdr", state: "ready" });
    expect(refreshed).toBe(1);
    const busy = fakeRegistry(true);
    await expect(nodeClaudeModeHandlers({ registry: busy.registry, config, stateDir: state.dir })["provider.claude_mode"]!({ mode: "sdk" }, agent(false))).rejects.toThrow("Claude 终端");
    expect(busy.calls).toEqual([]);
    state.done();
  });
});
