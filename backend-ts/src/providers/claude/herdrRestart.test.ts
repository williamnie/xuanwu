import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { ClaudeHerdrProvider } from "./herdrProvider.ts";
import { HerdrTerminalStore } from "./herdrState.ts";
import { resolveExecutionPolicy } from "../core/policyResolution.ts";
import { CLAUDE_EXECUTION_POLICY_CAPABILITIES, claudeExecutionPolicyAdapter } from "./executionPolicy.ts";
import { asProviderId, type ProviderEvent } from "../types.ts";
import type { HerdrRpc } from "./herdrTransport.ts";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

/** 一个跨 provider 实例存活的假 herdr：模拟玄武服务重启而 herdr 与 Claude 进程继续运行。 */
function fakeHerdr() {
  const state = { session: "", settings: "", status: "idle", owner: "", available: true };
  const calls: Array<{ method: string; params: Record<string, any> }> = [];
  const hook = async (event: string, data: Record<string, unknown> = {}) => {
    const config = readFileSync(join(dirname(state.settings), "curl.conf"), "utf8");
    const url = config.match(/url = "([^"]+)"/)![1];
    const token = config.match(/Authorization: Bearer ([^"]+)/)![1];
    const response = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ session_id: state.session, hook_event_name: event, ...data }) });
    return { status: response.status, body: await response.json().catch(() => null) as any };
  };
  const rpc: HerdrRpc = async (method, params) => {
    calls.push({ method, params });
    if (!state.available) throw new Error(`herdr ${method}: socket unavailable`);
    if (method === "workspace.create") return { root_pane: { pane_id: "w1:p1" } };
    if (method === "pane.send_input") {
      const command = String(params.text);
      state.session = command.match(/'--(?:session-id|resume)' '([^']+)'/)![1];
      state.owner = state.session;
      state.settings = command.match(/'--settings' '([^']+)'/)![1];
      await hook("SessionStart");
      return { type: "ok" };
    }
    if (method === "agent.get") return { agent: { agent_status: state.status, interactive_ready: true, agent_session: { value: state.owner } } };
    if (method === "agent.list") return { agents: [] };
    if (method === "agent.prompt") { state.status = "working"; await hook("UserPromptSubmit"); }
    return { type: "ok" };
  };
  return { state, calls, hook, rpc,
    finish: async () => { await hook("Stop", { last_assistant_message: "done" }); state.status = "idle"; } };
}

function setup() {
  const herdr = fakeHerdr();
  const stateDir = mkdtempSync(join(tmpdir(), "xuanwu-herdr-state-"));
  cleanups.push(() => rmSync(stateDir, { recursive: true, force: true }));
  const policy = resolveExecutionPolicy({ contract: "xw.execution-policy.v1", access: "unrestricted-host", approval: "ask-every-side-effect" }, {
    cwd: process.cwd(), invocationRef: "fixture", projectId: "fixture", providerId: asProviderId("claude"), transport: "herdr", providerVersion: "fixture", source: "local-user"
  }, CLAUDE_EXECUTION_POLICY_CAPABILITIES, claudeExecutionPolicyAdapter);
  const input = { cwd: process.cwd(), prompt: "native terminal task", policy };
  const start = () => {
    const events: ProviderEvent[] = [];
    const provider = new ClaudeHerdrProvider({ command: "claude", cwd: process.cwd(), env: {}, mode: "herdr", authMode: "local-cli", timeoutMs: 5000 }, {
      rpc: herdr.rpc, stateDir, pollMs: 5, eventSink: (event) => events.push(event),
      probe: () => ({ ready: true, version: "0.9.5", claude: "/usr/bin/claude", curl: Bun.which("curl")!, socket: "/fixture" })
    });
    cleanups.push(() => provider.stop());
    return { provider, events };
  };
  return { herdr, stateDir, input, start, store: () => new HerdrTerminalStore(stateDir) };
}

async function waitFor(check: () => boolean) {
  for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(10);
  expect(check()).toBe(true);
}

describe("Claude herdr restart reattachment", () => {
  test("stopping the service detaches without closing the pane; the next instance adopts and reuses it", async () => {
    const s = setup();
    const first = s.start();
    const session = await first.provider.createSession(s.input);
    await s.herdr.finish();
    await waitFor(() => first.events.some((e) => e.runEvent?.outcome === "succeeded"));
    await first.provider.stop();
    expect(s.herdr.calls.some((c) => c.method === "pane.close")).toBe(false);
    // 停机期间凭据配置被移除：hook 拿不到端口，工具调用由 curl 失败退出 2 拒绝。
    expect(existsSync(join(dirname(s.herdr.state.settings), "curl.conf"))).toBe(false);
    expect(existsSync(s.herdr.state.settings)).toBe(true);

    const second = s.start();
    await second.provider.whenAdopted();
    expect(second.provider.runtimeStatus().native_terminal?.sessions).toEqual([
      { session_id: session.thread_id, pane_id: "w1:p1", cwd: process.cwd(), busy: false, adopted: true }
    ]);
    const detail = await second.provider.readSession(session.thread_id, { includeTurns: false }).catch(() => null);
    expect(detail === null || (detail as any).native_terminal?.adopted === true).toBe(true);
    await second.provider.sendSessionMessage({ ...s.input, sessionId: session.thread_id, prompt: "follow up" });
    expect(s.herdr.calls.filter((c) => c.method === "workspace.create")).toHaveLength(1);
    // 新实例的 hooks 已重新挂上：审批仍走玄武策略。
    const decision = s.herdr.hook("PreToolUse", { tool_name: "Bash", tool_input: { command: "touch x" }, tool_use_id: "t1" });
    await waitFor(() => second.events.some((e) => e.runEvent?.kind === "approval_requested"));
    const request = second.events.find((e) => e.runEvent?.kind === "approval_requested")!;
    await second.provider.resolveApproval((request.payload as { id: string }).id, { decision: "deny" });
    expect((await decision).body.hookSpecificOutput.permissionDecision).toBe("deny");
  });

  test("a turn still running at restart is adopted; resume waits for Stop plus idle before typing", async () => {
    const s = setup();
    const first = s.start();
    const session = await first.provider.createSession(s.input);
    await first.provider.stop();
    expect(first.events.some((e) => e.runEvent?.outcome === "interrupted")).toBe(true);

    const second = s.start();
    await second.provider.whenAdopted();
    expect(second.provider.runtimeStatus().native_terminal?.sessions[0]?.busy).toBe(true);
    const prompts = () => s.herdr.calls.filter((c) => c.method === "agent.prompt").length;
    const resumed = second.provider.sendSessionMessage({ ...s.input, sessionId: session.thread_id, prompt: "continue" });
    await Bun.sleep(30);
    expect(prompts()).toBe(1);
    await s.herdr.finish();
    await resumed;
    expect(prompts()).toBe(2);
    expect(second.events.some((e) => e.runEvent?.outcome === "succeeded")).toBe(true);
  });

  test("a pane taken over by another session is never adopted or closed, and its hooks are removed", async () => {
    const s = setup();
    const first = s.start();
    await first.provider.createSession(s.input);
    await first.provider.stop();
    const hooksDir = dirname(s.herdr.state.settings);
    s.herdr.state.owner = crypto.randomUUID();

    const second = s.start();
    await second.provider.whenAdopted();
    expect(second.provider.runtimeStatus().active_sessions).toBe(0);
    expect(s.store().list()).toHaveLength(0);
    expect(existsSync(hooksDir)).toBe(false);
    expect(s.herdr.calls.some((c) => c.method === "pane.close")).toBe(false);
  });

  test("herdr unreachable at restart keeps the ledger for a later attempt with hooks disarmed", async () => {
    const s = setup();
    const first = s.start();
    await first.provider.createSession(s.input);
    await first.provider.stop();
    s.herdr.state.available = false;

    const second = s.start();
    await second.provider.whenAdopted();
    expect(second.provider.runtimeStatus().active_sessions).toBe(0);
    expect(s.store().list()).toHaveLength(1);
    expect(existsSync(s.herdr.state.settings)).toBe(true);
    expect(existsSync(join(dirname(s.herdr.state.settings), "curl.conf"))).toBe(false);
  });

  test("closing a session removes it from the ledger", async () => {
    const s = setup();
    const first = s.start();
    const session = await first.provider.createSession(s.input);
    expect(s.store().list().map((r) => r.id)).toEqual([session.thread_id]);
    await first.provider.interrupt({ session: { provider: "claude", sessionId: session.thread_id } });
    expect(s.store().list()).toHaveLength(0);
  });

  test("a relative stateDir still yields absolute hook settings, since Claude starts in the task cwd", () => {
    const dir = mkdtempSync(join(process.cwd(), ".herdr-rel-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const store = new HerdrTerminalStore(relative(process.cwd(), dir));
    expect(isAbsolute(store.root)).toBe(true);
    expect(isAbsolute(store.hooksDir(crypto.randomUUID()))).toBe(true);
  });
});
