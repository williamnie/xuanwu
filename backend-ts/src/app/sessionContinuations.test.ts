import { expect, test } from "bun:test";
import { mkdir, realpath, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { useTempDirs, useTestDatabase } from "../testing/harness.ts";
import { createDeviceToken } from "../http/app/deviceTokens.ts";
import { recordAgentSessionReport, readAgentSession } from "./externalAgentSessions.ts";
import { SessionContinuations } from "./sessionContinuations.ts";
import { NativeSessionContinuationExecutor } from "./sessionContinuationExecutor.ts";
import { resolveContinuationPath } from "./nativeSessionPaths.ts";
import { sessionOwner, type ContinuationCapability, type ContinuationUpdate } from "./sessionContinuationTypes.ts";
import { EventBus } from "../events/bus.ts";
import { NodeHub } from "../nodes/hub.ts";
import { nodeExecutionHandlers } from "../nodes/nodeExecutor.ts";
import { publicContinuation } from "./sessionContinuationStore.ts";
import { checkAppContract } from "./appContract.ts";
import { codexHeldReason } from "../providers/codex/writerLockHolder.ts";
import { until } from "../../test-support/sharedFixtures.ts";

const directory = useTempDirs("continuations-");
const database = useTestDatabase("continuations-db-");
const id = "019a1111-1111-7111-8111-111111111111";
const key = `codex:${id}`;
test("owner requires provisioned prefix; legacy tokens never default to local", () => {
  expect(sessionOwner("session-hook:local:1234-abcd")).toBe("local");
  expect(sessionOwner("session-hook:node_a5b972921a13:1234-abcd")).toBe("node_a5b972921a13");
  for (const value of ["064d49ff-0000", "", "session-hook:../x:y", "session-hook:local:"]) expect(sessionOwner(value)).toBeNull();
});

test("hub idempotency binds one turn; native prompt/Stop replay does not duplicate it", async () => {
  const db = await database(), cwd = await directory();
  const device = createDeviceToken(db, "local hook", "agent_report", `session-hook:local:${crypto.randomUUID()}`);
  recordAgentSessionReport(db, device.device.id, { agent: "codex", session_id: id, cwd, event: "stop", text: "previous", at: new Date(Date.now() - 60_000).toISOString() });
  let sends = 0;
  let emit!: (event: ContinuationUpdate) => void;
  const service = new SessionContinuations({ database: db, bus: new EventBus(), local: {
    inspect: async () => ({ can_reply: true, delivery: "resume" }),
    send: async (input, next) => { sends++; emit = next; return { message_id: input.message_id, status: "running", turn_id: "turn-1" }; }
  } });
  const first = await service.send(key, "hello", "client-0001");
  const again = await service.send(key, "hello", "client-0001");
  expect(again.message_id).toBe(first.message_id);
  await until(() => sends === 1 && readAgentSession(db, key)?.turns.length === 2);
  const nativePrompt = { agent: "codex" as const, session_id: id, cwd, event: "prompt" as const, text: "hello", at: new Date().toISOString() };
  recordAgentSessionReport(db, device.device.id, nativePrompt);
  recordAgentSessionReport(db, device.device.id, nativePrompt);
  const nativeStop = { ...nativePrompt, event: "stop" as const, text: "world", turn_id: "turn-1" };
  recordAgentSessionReport(db, device.device.id, nativeStop);
  recordAgentSessionReport(db, device.device.id, nativeStop);
  emit({ message_id: first.message_id, status: "completed", text: "world", turn_id: "turn-1" });
  expect(readAgentSession(db, key)?.turns).toHaveLength(2);
  expect(readAgentSession(db, key)?.turns.at(-1)).toMatchObject({ user: "hello", assistant: "world", message_id: first.message_id });
  expect(service.messages(key).at(-1)?.status).toBe("completed");
  await expect(service.send(key, "changed", "client-0001")).rejects.toThrow("已被使用");
  recordAgentSessionReport(db, device.device.id, { ...nativePrompt, at: new Date(Date.now() + 1000).toISOString() });
  expect(readAgentSession(db, key)?.turns).toHaveLength(3); // A new identical human prompt is preserved.
});

test("busy Claude is queued until the old native Stop and idle, then sent exactly once", async () => {
  const db = await database(), cwd = await directory();
  const device = createDeviceToken(db, "local hook", "agent_report", `session-hook:local:${crypto.randomUUID()}`);
  const sessionId = crypto.randomUUID(), sessionKey = `claude:${sessionId}`;
  recordAgentSessionReport(db, device.device.id, { agent: "claude", session_id: sessionId, cwd, event: "prompt", text: "current desktop turn", at: new Date(Date.now() - 10_000).toISOString() });
  let busy = true, sends = 0;
  const service = new SessionContinuations({ database: db, bus: new EventBus(), pollMs: 5, local: {
    inspect: async () => ({ can_reply: true, delivery: "live", busy }),
    send: async input => { sends++; return { message_id: input.message_id, status: "completed", text: "queued reply" }; }
  } });
  await service.send(sessionKey, "next native turn", "claude-queued-1");
  await Bun.sleep(20);
  expect(sends).toBe(0);
  busy = false; // Idle alone does not prove the previous turn finished.
  await Bun.sleep(20);
  expect(sends).toBe(0);
  recordAgentSessionReport(db, device.device.id, { agent: "claude", session_id: sessionId, cwd, event: "stop", text: "current done", at: new Date().toISOString() });
  await until(() => sends === 1);
  expect(service.messages(sessionKey).at(-1)?.status).toBe("completed");
});

test("old nodes and unknown owner fail explicitly; RPC version mismatch cannot deliver", async () => {
  const db = await database();
  const legacy = createDeviceToken(db, "legacy", "agent_report");
  recordAgentSessionReport(db, legacy.device.id, { agent: "codex", session_id: id, cwd: "/tmp", event: "stop", text: "old", at: new Date().toISOString() });
  const hub = new NodeHub();
  const service = new SessionContinuations({ database: db, bus: new EventBus(), nodeHub: hub });
  expect((await service.capability(key)).reason).toBe("重新安装本机 hooks 后可续聊");
  const remote = createDeviceToken(db, "remote", "agent_report", `session-hook:node_test:${crypto.randomUUID()}`);
  recordAgentSessionReport(db, remote.device.id, { agent: "codex", session_id: id, cwd: "/tmp", event: "end", at: new Date().toISOString() });
  expect((await service.capability(key)).reason).toContain("离线");
  hub.attach("node_test", { close() {}, write: frame => {
    const command = JSON.parse(frame.slice(6));
    hub.receive("node_test", [{ type: "res", id: command.id, ok: false, error: "unknown method: sessions.inspect" }]);
    return true;
  } });
  expect((await service.capability(key)).reason).toBe("需升级节点后才能续聊");
  const handlers = nodeExecutionHandlers(() => ({}));
  await expect(handlers["sessions.send"]!({ version: 0 }, {} as never)).rejects.toThrow("需升级节点");
});

test("remote owner uses sessions RPC, receives correlated completion, and rejects another node's updates", async () => {
  const db = await database(), root = await directory(), stateDir = await directory();
  const home = join(root, "codex"); await mkdir(join(home, "sessions"), { recursive: true });
  const path = join(home, "sessions", "rollout.jsonl");
  await writeFile(path, `${JSON.stringify({ type: "session_meta", payload: { id, cwd: root } })}\n${JSON.stringify({ type: "event_msg", payload: { type: "task_complete" } })}\n`);
  await utimes(path, 1, 1);
  let onEvent!: (event: any) => void;
  let sends = 0, seq = 0;
  const provider = { id: "codex", capabilities: ["sessions", "resume_session"], codexCredentialHome: home,
    readSession: async () => ({ cwd: root, path, isRunning: false }),
    sendSessionMessage: async (input: any) => { sends++; onEvent = input.onEvent; return { turn_id: "remote-turn" }; }
  } as any;
  const hub = new NodeHub();
  const handlers = nodeExecutionHandlers(() => ({ codex: provider }), { workDir: stateDir });
  const agent = { resolveAllowedPath: (value: string) => resolveContinuationPath(value, [root]),
    emitAppEvent: (event: unknown) => hub.receive("node_owner", [{ type: "event", runRef: "app", seq: ++seq, event }]) } as any;
  const methods: string[] = [];
  hub.attach("node_owner", { close() {}, write: frame => {
    const command = JSON.parse(frame.slice(6)); methods.push(command.method);
    void handlers[command.method]!(command.params, agent).then(result => hub.receive("node_owner", [{ type: "res", id: command.id, ok: true, result }]), error => hub.receive("node_owner", [{ type: "res", id: command.id, ok: false, error: String(error) }]));
    return true;
  } });
  const device = createDeviceToken(db, "owner", "agent_report", `session-hook:node_owner:${crypto.randomUUID()}`);
  recordAgentSessionReport(db, device.device.id, { agent: "codex", session_id: id, cwd: root, event: "stop", at: new Date().toISOString(), text: "old" });
  const service = new SessionContinuations({ database: db, bus: new EventBus(), nodeHub: hub });
  const message = await service.send(key, "remote hello", "remote-client-1");
  await until(() => sends === 1 && !!onEvent);
  hub.receive("node_other", [{ type: "event", runRef: "app", seq: 1, event: { type: "session.continuation", update: { message_id: message.message_id, status: "completed", text: "wrong node" } } }]);
  expect(service.messages(key).at(-1)?.status).not.toBe("completed");
  onEvent({ provider: "codex", type: "text", text: "remote reply" });
  onEvent({ provider: "codex", type: "done" });
  await until(() => service.messages(key).at(-1)?.status === "completed");
  expect(readAgentSession(db, key)?.turns.at(-1)?.assistant).toBe("remote reply");
  expect(methods).toContain("sessions.send");
  expect(sends).toBe(1);
});

test("Claude resumes at the authorized native root after a locally witnessed cd", async () => {
  const root = await realpath(await directory()), child = join(root, "backend-ts");
  await mkdir(child);
  const hookDir = await directory(), saved = process.env.XUANWU_AGENT_HOOK_DIR;
  const session_id = crypto.randomUUID();
  const target = { agent: "claude" as const, session_id, cwd: child };
  const inputDirs: string[] = [];
  let allowed = root;
  const executor = new NativeSessionContinuationExecutor({
    stateDir: await directory(),
    resolveAllowedPath: path => resolveContinuationPath(path, [allowed]),
    providers: () => ({ claude: {
      readSession: async () => ({ cwd: root }), sendSessionMessage: async () => {},
      inspectExternalSession: async () => ({ can_reply: true, delivery: "resume" }),
      sendExternalSessionMessage: async ({cwd}: {cwd: string}) => { inputDirs.push(cwd); return {}; },
    } as any }),
  });
  try {
    process.env.XUANWU_AGENT_HOOK_DIR = hookDir;
    const state = join(hookDir, `state-claude-${session_id}.json`);
    expect((await executor.inspect(target)).can_reply).toBe(false);
    await writeFile(state, JSON.stringify({session_id, cwd: root}));
    expect((await executor.inspect(target)).can_reply).toBe(false);
    await writeFile(state, JSON.stringify({session_id, cwd: child}));
    allowed = child;
    expect((await executor.inspect(target)).can_reply).toBe(false);
    allowed = root;
    expect(await executor.inspect(target)).toEqual({can_reply: true, delivery: "resume"});
    await executor.send({...target, message_id: crypto.randomUUID(), text: "isolated test"}, () => {});
    expect(inputDirs).toEqual([root]);
  } finally {
    if (saved === undefined) delete process.env.XUANWU_AGENT_HOOK_DIR;
    else process.env.XUANWU_AGENT_HOOK_DIR = saved;
  }
});

test("an undelivered message keeps its text so the session page can copy or re-edit it", () => {
  const base = { id: crypto.randomUUID(), session_key: key, client_message_id: "own-session-link-58", device_id: "d", cwd: "/tmp", text: "合并到 app-dev 并发布", status: "failed", reason: "未发送", native_turn_id: "", created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
  const failed = publicContinuation({ ...base, turn_seq: 0 } as never);
  expect(failed).toMatchObject({ status: "failed", text: "合并到 app-dev 并发布" });
  expect(checkAppContract("app.session_message.v1", failed)).toEqual([]);
  // 已落成会话轮次的，原文在 turns 里，不重复下发。
  expect(publicContinuation({ ...base, status: "completed", turn_seq: 3 } as never)).not.toHaveProperty("text");
});

test("a session held open on the computer is not sent: the text and who holds it are recorded instead", async () => {
  const db = await database(), cwd = await directory();
  const device = createDeviceToken(db, "local hook", "agent_report", `session-hook:local:${crypto.randomUUID()}`);
  recordAgentSessionReport(db, device.device.id, { agent: "codex", session_id: id, cwd, event: "stop", text: "previous", at: new Date(Date.now() - 60_000).toISOString() });
  let sends = 0;
  const service = new SessionContinuations({ database: db, bus: new EventBus(), local: {
    inspect: async () => ({ can_reply: false, held_by: "terminal", reason: codexHeldReason("terminal") }),
    send: async input => { sends++; return { message_id: input.message_id, status: "running" }; }
  } });
  const message = await service.send(key, "接着发 dev", "own-session-link-7");
  expect(message).toMatchObject({ status: "failed", text: "接着发 dev", reason: codexHeldReason("terminal") });
  expect(sends).toBe(0);
  expect(await service.capability(key)).toMatchObject({ can_reply: false, held_by: "terminal" });
});

test("pi-coding-agent and antigravity sessions can be inspected and continued via native sendSessionMessage", async () => {
  const cwd = await realpath(await directory());
  for (const agent of ["pi-coding-agent", "antigravity"] as const) {
    const id = crypto.randomUUID();
    const sent: string[] = [];
    const updates: ContinuationUpdate[] = [];
    const executor = new NativeSessionContinuationExecutor({
      stateDir: join(cwd, `state-${agent}`),
      resolveAllowedPath: async path => path,
      providers: () => ({
        [agent]: {
          id: agent as any,
          capabilities: ["sessions", "resume_session"],
          runtimeStatus: () => ({ ready: true } as any),
          readSession: async () => ({ cwd, isRunning: false }),
          sendSessionMessage: async (input: any) => {
            sent.push(input.prompt);
            // agy 的话是一段段整的，不是 text 事件。
            if (agent === "antigravity") for (const text of ["先看一眼", "antigravity 复核完成"]) input.onEvent?.({ provider: agent, type: "raw", raw: { method: "item/completed", payload: JSON.stringify({ item: { type: "agentMessage" } }) }, text, session: { provider: agent, sessionId: id, turnId: "t-1" } });
            else input.onEvent?.({ provider: agent, type: "text", text: `${agent} 复核完成`, session: { provider: agent, sessionId: id, turnId: "t-1" } });
            input.onEvent?.({ provider: agent, type: "done", session: { provider: agent, sessionId: id, turnId: "t-1" } });
            return { provider: agent, provider_session_id: id, sessionId: id, turn_id: "t-1" };
          }
        } as any
      })
    });
    expect(await executor.inspect({ agent, session_id: id, cwd })).toMatchObject({ can_reply: true, busy: false, delivery: "resume" });
    const result = await executor.send({ agent, session_id: id, cwd, message_id: crypto.randomUUID(), text: "继续排查" }, update => updates.push(update));
    expect(sent).toEqual(["继续排查"]);
    const text = agent === "antigravity" ? "先看一眼\n\nantigravity 复核完成" : `${agent} 复核完成`;
    expect(result).toMatchObject({ status: "completed", text });
    expect(updates.map(u => u.status)).toContain("running");
    expect(updates.at(-1)).toMatchObject({ status: "completed", text });
  }
});

test("agy 会话能选模型、能带图；窗口开着时送进窗口，不带设置和图；在普通终端里开着时不送并说清楚", async () => {
  const cwd = await realpath(await directory()), id = crypto.randomUUID(), work = join(cwd, "work"), picture = join(work, "图.png");
  await mkdir(work);
  await writeFile(picture, "图");
  let can: ContinuationCapability = { can_reply: true, busy: false, delivery: "resume" };
  const sent: Array<Record<string, unknown>> = [];
  const executor = new NativeSessionContinuationExecutor({
    stateDir: join(cwd, "state"), attachmentWork: work, resolveAllowedPath: async path => path,
    providers: () => ({ antigravity: {
      id: "antigravity", capabilities: [], runtimeStatus: () => ({ ready: true }), readSession: async () => ({ cwd, isRunning: false }),
      listModels: async () => [{ id: "gemini-4-neon-low", model: "gemini-4-neon-low", displayName: "Gemini Neon (Low)", supportedReasoningEfforts: [] }],
      sendSessionMessage: async () => { throw new Error("主人自己的会话不走这里"); },
      inspectExternalSession: async () => can,
      sendExternalSessionMessage: async (input: any) => { sent.push(input); input.onEvent?.({ provider: "antigravity", type: "done", session: { provider: "antigravity", sessionId: id } }); return {}; },
    } as any }),
  });
  const target = { agent: "antigravity" as const, session_id: id, cwd };
  const send = (more: object = {}) => executor.send({ ...target, message_id: crypto.randomUUID(), text: "看图", images: [picture], ...more }, () => undefined);
  expect(await executor.inspect(target, true)).toMatchObject({ delivery: "resume", models: [{ id: "gemini-4-neon-low", name: "Gemini Neon (Low)" }] });
  expect(await send({ settings: { model: "gemini-4-neon-low" } })).toMatchObject({ status: "completed" });
  expect(sent.at(-1)).toMatchObject({ model: "gemini-4-neon-low", images: [{ type: "localImage", path: picture }] });
  can = { can_reply: true, busy: false, delivery: "live" };
  expect(await executor.inspect(target, true)).not.toHaveProperty("models");
  expect(await send({ settings: { model: "gemini-4-neon-low" } })).toMatchObject({ status: "failed", reason: expect.stringContaining("沿用原设置") });
  expect(await send()).toMatchObject({ status: "completed" });
  expect(sent.at(-1)).not.toHaveProperty("images");
  can = { can_reply: false, held_by: "terminal", reason: "在终端里开着" };
  expect(await executor.inspect(target)).toMatchObject({ can_reply: false, held_by: "terminal", reason: "在终端里开着" });
  expect(await send()).toMatchObject({ status: "failed", reason: "在终端里开着" });
  expect(sent).toHaveLength(2);
});
