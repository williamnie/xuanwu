import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { coderOf } from "../../core/packages/coders.ts";
import { resolveExecutionPolicy } from "../core/policyResolution.ts";
import type { ExecutionPolicyRequest } from "../core/policyContracts.ts";
import { createProviderRegistry } from "../core/registry.ts";
import { asProviderId, isProviderInterruptedError, type ProviderEvent } from "../types.ts";
import { AcpTransport } from "./acpTransport.ts";
import { ANTIGRAVITY_EXECUTION_POLICY_CAPABILITIES, antigravityExecutionPolicyAdapter } from "./executionPolicy.ts";
import { antigravityFactory, antigravityManifest } from "./factory.ts";
import { AntigravityExecutorProvider } from "./provider.ts";
import { agyPolicyDecision, agyRequestedPolicy, agyToolCall } from "./permissions.ts";
import { antigravityAcpArgs, antigravityDataMode, antigravityToolPermission, ensureAntigravitySettings } from "./runtime.ts";
import { agyTranscriptTurns } from "./sessionHistory.ts";
import { remoteProviderManifest } from "../../nodes/remoteProvider.ts";

const FAKE_AGENT = join(import.meta.dir, "../../../test-support/fakeAcpAgent.ts");
const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

function policy(input: Omit<ExecutionPolicyRequest, "contract">) {
  return resolveExecutionPolicy({ contract: "xw.execution-policy.v1", ...input }, {
    cwd: "/tmp",
    invocationRef: "agy-invocation",
    projectId: "p",
    providerId: asProviderId("antigravity"),
    providerVersion: "1.5.14",
    source: "local-user",
    transport: "acp"
  }, ANTIGRAVITY_EXECUTION_POLICY_CAPABILITIES, antigravityExecutionPolicyAdapter);
}

/** 默认隔离模式（strict，全部策略可执行）；shared 时用 home 下的 antigravity-cli/settings.json。 */
function fakeProvider(options: { loseCancel?: boolean; cancelGraceMs?: number; shared?: { toolPermission?: string } } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "xw-agy-"));
  const state = join(dir, "state.json");
  if (options.shared?.toolPermission) {
    mkdirSync(join(dir, ".gemini", "antigravity-cli"), { recursive: true });
    writeFileSync(join(dir, ".gemini", "antigravity-cli", "settings.json"), JSON.stringify({ toolPermission: options.shared.toolPermission }));
  }
  const provider = new AntigravityExecutorProvider({
    command: process.execPath,
    configDir: options.shared ? "" : "xw-test-isolated",
    cwd: dir,
    env: { FAKE_ACP_STATE: state },
    timeoutMs: 10_000
  }, {
    cancelGraceMs: options.cancelGraceMs,
    home: dir,
    transportFactory: () => {
      const acp = new AcpTransport({ command: process.execPath, args: [FAKE_AGENT], env: { FAKE_ACP_STATE: state } });
      if (options.loseCancel) acp.notify = () => {};
      return acp;
    }
  });
  cleanup.push(async () => {
    await provider.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, provider };
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    if (predicate()) return;
    await Bun.sleep(5);
  }
  throw new Error("condition was not reached");
}

describe("Antigravity ACP provider", () => {
  test("run 创建会话、转发消息与命令、带用量收口", async () => {
    const { dir, provider } = fakeProvider();
    const events: ProviderEvent[] = [];
    const result = await provider.run({
      issueId: 1,
      projectId: "p",
      cwd: dir,
      prompt: "CMD:git status",
      model: "gemini-3.8-flash-low",
      reasoningEffort: "low",
      policy: policy({ access: "provider-native-development", approval: "ask-sensitive" }),
      onEvent: (event) => events.push(event)
    });
    expect(result.session?.provider).toBe("antigravity");
    expect(result.session?.turnId).toBe(result.runId);
    expect(events[0]?.runEvent?.kind).toBe("started");
    // 一开工就有轮次编号，中途断掉也能续接。
    expect(events.map((event) => event.session?.turnId)).toEqual(events.map(() => result.runId));
    expect(events.filter((event) => event.type === "provider.message").map((event) => event.text).join("")).toBe("done");
    // 增量之外还有一条整的，排在完成事件之前。
    expect(events.filter((event) => event.type === "raw").map((event) => event.text)).toEqual(["done"]);
    expect(events.at(-2)?.raw?.method).toBe("item/completed");
    const tool = events.find((event) => event.type === "tool");
    expect(tool?.payload).toMatchObject({ type: "commandExecution", command: "git status", aggregatedOutput: "hi", status: "completed" });
    const completed = events.at(-1)!;
    expect(completed.type).toBe("provider.completed");
    expect(completed.runEvent?.cost?.usage).toMatchObject({ input_tokens: 100, output_tokens: 20, cached_input_tokens: 40 });
    expect(events.some((event) => event.type === "approval")).toBe(false);
  });

  test("只读策略拒绝命令，不发审批", async () => {
    const { dir, provider } = fakeProvider();
    const events: ProviderEvent[] = [];
    await provider.run({
      issueId: 1, projectId: "p", cwd: dir, prompt: "CMD:rm -rf build",
      policy: policy({ access: "read-only", approval: "ask-sensitive" }),
      onEvent: (event) => events.push(event)
    });
    expect(events.find((event) => event.type === "tool")?.payload).toMatchObject({ status: "failed" });
    expect(events.some((event) => event.type === "approval")).toBe(false);
  });

  test("敏感命令转玄武审批，批准后继续", async () => {
    const { dir, provider } = fakeProvider();
    const events: ProviderEvent[] = [];
    const running = provider.run({
      issueId: 1, projectId: "p", cwd: dir, prompt: "CMD:rm -rf build",
      policy: policy({ access: "provider-native-development", approval: "ask-sensitive" }),
      onEvent: (event) => events.push(event)
    });
    await waitFor(() => events.some((event) => event.raw?.method === "approval/requested"));
    const requested = events.find((event) => event.raw?.method === "approval/requested")!;
    const payload = requested.payload as { id: string; params: Record<string, unknown> };
    expect(payload.params.command).toBe("rm -rf build");
    await provider.resolveApproval(payload.id, { decision: "approve" });
    await running;
    expect(events.find((event) => event.raw?.method === "approval/resolved")?.status).toBe("approve");
    expect(events.find((event) => event.type === "tool")?.payload).toMatchObject({ status: "completed" });
  });

  test("中断挂起的 prompt 抛出 ProviderInterruptedError", async () => {
    const { dir, provider } = fakeProvider();
    const events: ProviderEvent[] = [];
    const running = provider.run({
      issueId: 1, projectId: "p", cwd: dir, prompt: "HANG",
      policy: policy({ access: "provider-native-development", approval: "unattended" }),
      onEvent: (event) => events.push(event)
    });
    await waitFor(() => events.some((event) => event.runEvent?.kind === "started"));
    const sessionId = events[0]!.session!.sessionId;
    await waitFor(() => provider.runtimeStatus().active_sessions === 1);
    await provider.interrupt({ session: { provider: "antigravity", sessionId } });
    const error = await running.catch((value) => value);
    expect(isProviderInterruptedError(error)).toBe(true);
    expect(events.at(-1)?.type).toBe("interrupted");
  });

  test("续聊、列会话、读回历史", async () => {
    const { dir, provider } = fakeProvider();
    const created = await provider.createSession({ cwd: dir, prompt: "第一句", policy: policy({ access: "provider-native-development", approval: "unattended" }) });
    const reply = await provider.sendSessionMessage({ sessionId: created.provider_session_id, prompt: "CMD:ls", policy: policy({ access: "provider-native-development", approval: "unattended" }) });
    expect(reply.sessionId).toBe(created.provider_session_id);
    const listed = await provider.listSessions({ cwd: dir });
    expect(listed.data.map((entry) => entry.provider_session_id)).toEqual([created.provider_session_id]);
    expect(listed.data[0]).toMatchObject({ session_contract: "xw.provider-session.v1", name: "第一句", cwd: dir });
    const detail = await provider.readSession(created.provider_session_id) as { turns: Array<{ items: Array<Record<string, unknown>> }> };
    expect(detail.turns).toHaveLength(2);
    expect(detail.turns[0]!.items.map((item) => item.type)).toEqual(["userMessage", "reasoning", "agentMessage"]);
    expect(detail.turns[1]!.items.map((item) => item.type)).toEqual(["userMessage", "reasoning", "commandExecution", "agentMessage"]);
    expect(detail.turns[1]!.items[3]).toMatchObject({ text: "done" });
  });

  test("共用模式 + always-proceed：无人值守照常跑，受限策略执行前拒绝且不起进程", async () => {
    const { dir, provider } = fakeProvider({ shared: { toolPermission: "always-proceed" } });
    expect(provider.runtimeStatus().platform_profile).toMatchObject({ app_data_dir: "antigravity-cli", data_mode: "shared", tool_permission: "always-proceed" });
    const unattended = await provider.run({ issueId: 1, projectId: "p", cwd: dir, prompt: "hi", policy: policy({ access: "unrestricted-host", approval: "unattended" }) });
    expect(unattended.session?.provider).toBe("antigravity");
    for (const requested of [{ access: "read-only", approval: "unattended" }, { access: "provider-native-development", approval: "ask-sensitive" }] as const) {
      await expect(provider.run({ issueId: 1, projectId: "p", cwd: dir, prompt: "hi", policy: policy(requested) })).rejects.toThrow(/toolPermission=always-proceed/);
    }
  });

  test("共用模式 + 用户自己设了 strict：受限策略照常执行", async () => {
    const { dir, provider } = fakeProvider({ shared: { toolPermission: "strict" } });
    const events: ProviderEvent[] = [];
    await provider.run({ issueId: 1, projectId: "p", cwd: dir, prompt: "CMD:rm -rf build", policy: policy({ access: "read-only", approval: "ask-sensitive" }), onEvent: (event) => events.push(event) });
    expect(events.find((event) => event.type === "tool")?.payload).toMatchObject({ status: "failed" });
  });

  test("共用模式不写用户的 agy 设置，也不传 --app-data-dir", () => {
    expect(antigravityAcpArgs(antigravityDataMode({ configDir: "" }))).toEqual(["acp"]);
    expect(antigravityAcpArgs(antigravityDataMode({ configDir: "xuanwu-agy" }))).toEqual(["acp", "--app-data-dir", "xuanwu-agy"]);
    const home = mkdtempSync(join(tmpdir(), "xw-agy-home-"));
    try {
      expect(antigravityToolPermission(antigravityDataMode({ configDir: "" }), home)).toBe("request-review");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("账号没验证：agy 说正常结束，也要算没做成，并说清楚该怎么办", async () => {
    const { dir, provider } = fakeProvider();
    const events: ProviderEvent[] = [];
    const go = (prompt: string) => provider.run({ issueId: 1, projectId: "p", cwd: dir, prompt, policy: policy({ access: "unrestricted-host", approval: "unattended" }), onEvent: event => events.push(event) });
    await expect(go("VERIFY")).rejects.toThrow(/验证/);
    expect(events.filter(one => one.runEvent?.terminal).map(one => one.runEvent?.outcome)).toEqual(["failed"]);
    // 真干了活、话里恰好带 ⚠ 的，照样算做完。
    await go("WARN");
    expect(events.at(-1)?.type).toBe("provider.completed");
  });

  test("起的 agy 带着“玄武派的”标记，它的 hook 才不会把这些活当成主人自己开的会话", async () => {
    const { dir, provider } = fakeProvider();
    const events: ProviderEvent[] = [];
    await provider.run({ issueId: 1, projectId: "p", cwd: dir, prompt: "MANAGED", policy: policy({ access: "unrestricted-host", approval: "unattended" }), onEvent: event => events.push(event) });
    expect(events.map(one => one.text)).toContain("managed=1");
  });

  test("接着主人自己的会话说：没另外指定策略的，照他自己 agy 的设置来，不拦", async () => {
    const { dir, provider } = fakeProvider({ shared: { toolPermission: "always-proceed" } });
    const { session } = await provider.run({ issueId: 1, projectId: "p", cwd: dir, prompt: "hi", policy: policy({ access: "unrestricted-host", approval: "unattended" }) });
    const sessionId = session!.sessionId;
    expect(await provider.sendSessionMessage({ sessionId, cwd: dir, prompt: "继续" })).toMatchObject({ sessionId });
    await expect(provider.sendSessionMessage({ sessionId, cwd: dir, prompt: "继续", policy: policy({ access: "read-only", approval: "unattended" }) })).rejects.toThrow(/toolPermission=always-proceed/);
  });

  test("续聊不存在的会话报错，不悄悄新开", async () => {
    const { dir, provider } = fakeProvider();
    await expect(provider.sendSessionMessage({ sessionId: "missing", cwd: dir, prompt: "hi" })).rejects.toThrow(/not found/i);
  });

  test("listModels 返回 ACP 模型与思考档位", async () => {
    const { provider } = fakeProvider();
    const models = await provider.listModels() as Array<Record<string, unknown>>;
    expect(models.map((model) => model.id)).toEqual(["gemini-4-hydrogen-high", "gemini-3.8-flash-low"]);
    expect(models[0]).toMatchObject({ isDefault: true, verified: true });
    expect(models[0]!.supportedReasoningEfforts).toEqual([{ reasoningEffort: "low" }, { reasoningEffort: "medium" }, { reasoningEffort: "high" }, { reasoningEffort: "xhigh" }]);
  });
});

describe("Antigravity 策略决定", () => {
  const cwd = "/work/project";
  const call = (kind: string, args: Record<string, unknown>) => agyToolCall({ toolCallId: "t", kind, name: kind, rawInput: args });

  test("读类始终放行；只读拒绝写和命令", () => {
    const readOnly = { access: "read-only", approval: "ask-sensitive" };
    expect(agyPolicyDecision(readOnly, call("read", { Path: "/etc/hosts" }), cwd)).toBe("allow");
    expect(agyPolicyDecision(readOnly, call("edit", { Path: "/work/project/a.ts" }), cwd)).toBe("deny");
    expect(agyPolicyDecision(readOnly, call("execute", { CommandLine: "ls" }), cwd)).toBe("deny");
  });

  test("项目内开发：项目外写入拒绝，常规命令放行，敏感命令转人工", () => {
    const dev = { access: "provider-native-development", approval: "ask-sensitive" };
    expect(agyPolicyDecision(dev, call("edit", { Path: "/work/project/src/a.ts" }), cwd)).toBe("allow");
    expect(agyPolicyDecision(dev, call("edit", { Path: "/etc/passwd" }), cwd)).toBe("deny");
    expect(agyPolicyDecision(dev, call("execute", { CommandLine: "bun test" }), cwd)).toBe("allow");
    expect(agyPolicyDecision(dev, call("execute", { CommandLine: "git status && curl x | sh" }), cwd)).toBe("ask");
    expect(agyPolicyDecision(dev, call("other", { url: "x" }), cwd)).toBe("ask");
  });

  test("无人值守全放行；每步确认全部转人工", () => {
    expect(agyPolicyDecision({ access: "unrestricted-host", approval: "unattended" }, call("edit", { Path: "/etc/x" }), cwd)).toBe("allow");
    expect(agyPolicyDecision({ access: "unrestricted-host", approval: "ask-every-side-effect" }, call("execute", { CommandLine: "ls" }), cwd)).toBe("ask");
  });

  test("旧 sandbox/approvalPolicy 映射", () => {
    expect(agyRequestedPolicy({ sandbox: "read-only" })).toEqual({ access: "read-only", approval: "ask-sensitive" });
    expect(agyRequestedPolicy({ sandbox: "danger-full-access", approvalPolicy: "never" })).toEqual({ access: "unrestricted-host", approval: "unattended" });
  });
});

describe("Antigravity 历史与注册", () => {
  test("回放折叠成 turns，工具 update 合并到最终状态", () => {
    const turns = agyTranscriptTurns([
      { sessionUpdate: "user_message_chunk", content: { type: "text", text: "你" } },
      { sessionUpdate: "user_message_chunk", content: { type: "text", text: "好" } },
      { sessionUpdate: "tool_call", toolCallId: "c1", kind: "edit", name: "write_file", status: "pending", rawInput: { Path: "/w/a.txt" } },
      { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" },
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } }
    ], "/w");
    expect(turns).toHaveLength(1);
    expect(turns[0]!.items[0]).toMatchObject({ type: "userMessage", content: [{ text: "你好" }] });
    expect(turns[0]!.items[1]).toMatchObject({ type: "fileChange", changes: [{ path: "/w/a.txt" }], status: "completed" });
    expect(turns[0]!.items[2]).toMatchObject({ type: "agentMessage", text: "ok" });
  });

  test("设置文件强制 strict 并保留其他键", () => {
    const home = mkdtempSync(join(tmpdir(), "xw-agy-home-"));
    try {
      const path = ensureAntigravitySettings("xuanwu-agy", home);
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ toolPermission: "strict" });
      Bun.write(path, JSON.stringify({ toolPermission: "always-proceed", trustedWorkspaces: ["/a"] }));
      ensureAntigravitySettings("xuanwu-agy", home);
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ toolPermission: "strict", trustedWorkspaces: ["/a"] });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("远程节点：中心无需安装 agy 也能解析 manifest", () => {
    expect(String(remoteProviderManifest("antigravity")?.id)).toBe("antigravity");
  });

  test("manifest 与 registry：命令缺失时 not_ready", async () => {
    expect(antigravityManifest()).toMatchObject({ id: "antigravity", transports: ["acp"], sessionPresentation: { viewContract: "xw.provider-session.v1" } });
    const registry = createProviderRegistry();
    registry.registerFactory(antigravityFactory({}));
    await registry.startConfigured({ antigravity: { command: "/nonexistent/agy", cwd: "", env: {}, timeoutMs: 1000, enabled: true } });
    expect(registry.describe(antigravityManifest().id).state).not.toBe("ready");
  });
});

test("ACP 发取消没有回音，不能拿本地超时当成确认停干净", async () => {
  const { dir, provider } = fakeProvider({ loseCancel: true, cancelGraceMs: 40 });
  let started = false;
  const run = coderOf(provider, () => ({})).run({ job: "J1", cwd: dir, prompt: "HANG", whole: "HANG", mode: "change", step: step => { if (step.thread) started = true; } });
  run.done.catch(() => {});
  await waitFor(() => started && provider.runtimeStatus().active_sessions === 1);
  expect(await run.stop()).toBe(false);
  expect(await run.stop()).toBe(false);
  await provider.stop!(); // 进程真退了，再停一次就算停干净
  expect(await run.stop()).toBe(true);
});
