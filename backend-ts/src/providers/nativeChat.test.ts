import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { until } from "../../test-support/sharedFixtures.ts";
import { AntigravityExecutorProvider } from "./antigravity/provider.ts";
import { AcpTransport } from "./antigravity/acpTransport.ts";
import { ClaudeHerdrProvider } from "./claude/herdrProvider.ts";
import { CodexAdapter } from "./codex/adapter.ts";
import { normalizeCodexEvent } from "./codex/events.ts";
import { CodexExecutorProvider } from "./codex/provider.ts";
import { FakeCodexEventSource, FakeCodexIssueAdapter, FakeCodexRuntimeControl } from "./codex/providerTestFixtures.ts";
import type { ProviderEvent } from "./types.ts";

const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const release of cleanups.splice(0).reverse()) await release(); });
function chat(model: string, prompt = "原话\n第二行") {
  const cwd = mkdtempSync(join(tmpdir(), "xw-native-chat-")), events: ProviderEvent[] = [];
  cleanups.push(() => rmSync(cwd, { recursive: true, force: true }));
  return { input: { cwd, model, prompt, onEvent: (event: ProviderEvent) => events.push(event) }, events };
}

test("直聊 Codex 首句使用用户线程和所选模型，不带派单指令，首轮授权与终态按线程和轮次转交", async () => {
  const adapter = new FakeCodexIssueAdapter(), source = new FakeCodexEventSource(), leases = new FakeCodexRuntimeControl();
  const provider = new CodexExecutorProvider(adapter, "这是派单指令", source, leases);
  const { input, events } = chat("model-test");
  const session = { provider: "codex" as const, sessionId: "thread-1", turnId: "turn-1" };
  const start = adapter.startTurn.bind(adapter);
  adapter.startTurn = async (...args) => {
    source.emit({ provider: "codex", type: "approval", session, raw: { method: "approval/requested" } });
    source.emit({ provider: "codex", type: "done", session: { ...session, turnId: "other-turn" } });
    return start(...args);
  };
  const result = await provider.createNativeSession(input);
  expect(result).toMatchObject({ provider_session_id: session.sessionId, turn_id: session.turnId });
  expect(adapter.calls.find(c => c.method === "thread/start")?.params).toMatchObject({
    cwd: input.cwd, threadSource: "user", model: input.model, sandbox: "workspace-write", approvalPolicy: "on-request",
  });
  expect(JSON.stringify(adapter.calls)).not.toContain("这是派单指令");
  expect(adapter.calls.map(c => c.method)).not.toContain("thread/name/set");
  expect(adapter.calls.filter(c => c.method === "turn/start").map(c => c.params)).toMatchObject([{
    threadID: session.sessionId, input: [{ type: "text", text: input.prompt }], options: { model: input.model },
  }]);
  expect(events.filter(e => e.type === "approval")).toHaveLength(1);
  expect(events.some(e => e.type === "done")).toBe(false);
  source.emit({ provider: "codex", type: "done", session });
  await until(() => events.some(e => e.type === "done"));
  expect(leases.released).toBe(1);
  expect(source.handlers.size).toBe(0);
});

for (const mode of ["首轮", "续聊"] as const) test("直聊 Codex " + mode + "自动重试期间继续等待同一轮，真实终态才结束", async () => {
  const adapter = new FakeCodexIssueAdapter(), source = new FakeCodexEventSource(), leases = new FakeCodexRuntimeControl();
  const provider = new CodexExecutorProvider(adapter, "", source, leases);
  const { input, events } = chat("model-test");
  if (mode === "首轮") await provider.createNativeSession(input);
  else await provider.sendSessionMessage({ ...input, sessionId: "thread-1" });
  const target = { threadId: "thread-1", turnId: "turn-1" };
  const retry = normalizeCodexEvent({ method: "error", params: { ...target, willRetry: true, message: "stream interrupted" } });
  source.emit(retry);
  source.emit(retry);
  expect(source.handlers.size).toBe(1);
  expect(leases.acquired.length).toBeGreaterThan(1);
  source.emit(normalizeCodexEvent({ method: "approval/requested", params: target }));
  source.emit(normalizeCodexEvent({ method: "turn/completed", params: { ...target, turn: { id: target.turnId, status: "completed" } } }));
  await until(() => events.some(e => e.type === "done"));
  expect(events.some(e => e.type === "error")).toBe(false);
  expect(events.some(e => e.runEvent?.kind === "approval_requested")).toBe(true);
  expect(leases.released).toBe(leases.acquired.length);
  expect(source.handlers.size).toBe(0);
  expect(adapter.calls.filter(c => c.method === "turn/start").map(c => c.params)).toMatchObject([{ options: { model: input.model } }]);
});

test("直聊 Codex 首轮发送失败时不重发，取消事件监听并归还进程", async () => {
  const adapter = new FakeCodexIssueAdapter(), source = new FakeCodexEventSource(), leases = new FakeCodexRuntimeControl();
  const provider = new CodexExecutorProvider(adapter, "", source, leases);
  adapter.startTurnError = new Error("fixture no turn");
  await expect(provider.createNativeSession(chat("model-test").input)).rejects.toThrow("fixture no turn");
  expect(adapter.calls.filter(c => c.method === "turn/start")).toHaveLength(1);
  expect(leases.released).toBe(1);
  expect(source.handlers.size).toBe(0);
});

test("直聊 Codex RPC 没有派单指令，续接返回另一段会话时不发第二句", async () => {
  const calls: Array<{ method: string; params: unknown }> = [];
  const adapter = new CodexAdapter({
    async request(method, params) {
      calls.push({ method, params });
      if (method === "thread/start") return { thread: { id: "own" } };
      if (method === "thread/resume") return { thread: { id: "other" } };
      if (method === "turn/start") return { turn: { id: "first" } };
      return {};
    },
  });
  const provider = new CodexExecutorProvider(adapter);
  const { input } = chat("model-test");
  const result = await provider.createNativeSession(input);
  expect(calls.find(c => c.method === "thread/start")?.params).toMatchObject({
    developerInstructions: "", threadSource: "user", sandbox: "workspace-write", approvalPolicy: "on-request",
  });
  await expect(provider.sendSessionMessage({ sessionId: result.provider_session_id, cwd: input.cwd, prompt: "继续" })).rejects.toThrow();
  expect(calls.filter(c => c.method === "turn/start")).toHaveLength(1);
});

test("直聊 Claude 在原生终端启动所选模型，权限问题由主人回答，能在同一个终端继续", async () => {
  const { input, events } = chat("sonnet");
  let command = "", id = "";
  const prompts: string[] = [];
  class Fixture extends ClaudeHerdrProvider {
    fire(event: string, body = {}) { return this.hook(this.terminals.get(id)!, { hook_event_name: event, ...body }); }
  }
  const provider: Fixture = new Fixture({ command: "claude", cwd: input.cwd, env: {}, mode: "herdr", authMode: "local-cli", timeoutMs: 3000 }, {
    probe: () => ({ ready: true, version: "0.9.5", claude: "/fixture/claude", curl: "/fixture/curl", socket: "/fixture" }),
    pollMs: 5,
    async rpc(method, params) {
      if (method === "workspace.create") return { root_pane: { pane_id: "w1:p1" } };
      if (method === "pane.send_input") {
        command = String(params.text);
        id = command.match(/'--session-id' '([^']+)'/)![1];
        await provider.fire("SessionStart");
      }
      if (method === "agent.get") return { agent: { agent_status: "idle", agent_session: { value: id } } };
      if (method === "agent.prompt") { prompts.push(String(params.text)); await provider.fire("UserPromptSubmit"); }
      return {};
    },
  });
  cleanups.push(() => provider.stop());
  const result = await provider.createNativeSession(input);
  expect(result.provider_session_id).toBe(id);
  expect(command).toContain("'--model' 'sonnet'");
  expect(command).not.toContain("bypass");
  expect(prompts).toEqual([input.prompt]);
  const pending = provider.fire("PermissionRequest", { tool_name: "Bash", tool_input: { command: "example" } });
  const approval = events.find(e => e.approvalPrompt)?.approvalPrompt;
  expect(approval).toBeDefined();
  await provider.resolveApproval(approval!.id, { decision: "deny" });
  expect(await pending).toMatchObject({ hookSpecificOutput: { decision: { behavior: "deny" } } });
  await provider.fire("Stop", { last_assistant_message: "答复" });
  await until(() => events.some(e => e.type === "done"));
  const continued = await provider.sendExternalSessionMessage({ cwd: input.cwd, sessionId: id, prompt: "继续" });
  expect(continued.provider_session_id).toBe(result.provider_session_id);
  expect(prompts).toEqual([input.prompt, "继续"]);
});

test("直聊 Antigravity 不等首轮授权结束就返回会话，后续仍能收到完成事件", async () => {
  const { input, events } = chat("gemini-3.8-flash-low", "CMD:example --fixture");
  const state = join(input.cwd, "state.json");
  const provider = new AntigravityExecutorProvider({ command: process.execPath, configDir: "", cwd: input.cwd, env: {}, timeoutMs: 3000 }, {
    home: input.cwd, transportFactory: () => new AcpTransport({
      command: process.execPath, args: [join(import.meta.dir, "../../test-support/fakeAcpAgent.ts")], env: { FAKE_ACP_STATE: state },
    }),
  });
  cleanups.push(() => provider.stop());
  const result = await provider.createNativeSession(input);
  await until(() => events.some(e => !!e.approvalPrompt));
  const approval = events.find(e => e.approvalPrompt)!.approvalPrompt!;
  expect(events[0].session?.sessionId).toBe(result.provider_session_id);
  expect(events.some(e => e.runEvent?.terminal)).toBe(false);
  const [[id, entry]] = JSON.parse(readFileSync(state, "utf8"));
  expect(id).toBe(result.provider_session_id);
  expect(entry.model).toBe(input.model);
  expect(entry.history[0].content.text).toBe(input.prompt);
  await provider.resolveApproval(approval.id, { decision: "deny" });
  await until(() => events.some(e => e.runEvent?.terminal));
  expect(events.at(-1)?.runEvent?.outcome).toBe("succeeded");
});

test("直聊 Codex 的思考档和 Fast 同时传到 thread/start 和首轮 turn/start 的真实 RPC 参数", async () => {
  const calls: Array<{ method: string; params: unknown }> = [];
  const adapter = new CodexAdapter({
    async request(method, params) {
      calls.push({ method, params });
      if (method === "thread/start") return { thread: { id: "own" } };
      if (method === "turn/start") return { turn: { id: "first" } };
      return {};
    },
  });
  const provider = new CodexExecutorProvider(adapter);
  const { input } = chat("model-test");
  await provider.createNativeSession({ ...input, reasoningEffort: "high", serviceTier: "priority" });
  expect(calls.find(c => c.method === "thread/start")?.params).toMatchObject({
    model: input.model, serviceTier: "priority", config: { model_reasoning_effort: "high" }, sandbox: "workspace-write", approvalPolicy: "on-request",
  });
  expect(calls.find(c => c.method === "turn/start")?.params).toMatchObject({
    model: input.model, effort: "high", serviceTier: "priority", threadId: "own", approvalPolicy: "on-request",
  });
});
