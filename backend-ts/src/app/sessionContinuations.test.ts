import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { appendFile, mkdir, realpath, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { useTempDirs, useTestDatabase } from "../testing/harness.ts";
import { createDeviceToken } from "../http/app/deviceTokens.ts";
import { recordAgentSessionReport, readAgentSession } from "./externalAgentSessions.ts";
import { SessionContinuations } from "./sessionContinuations.ts";
import { NativeSessionContinuationExecutor, resolveContinuationPath, verifyNativeCodex } from "./sessionContinuationExecutor.ts";
import { sessionOwner, type ContinuationUpdate } from "./sessionContinuationTypes.ts";
import { EventBus } from "../events/bus.ts";
import { NodeHub } from "../nodes/hub.ts";
import { CodexAdapter } from "../providers/codex/adapter.ts";
import { CodexExecutorProvider } from "../providers/codex/provider.ts";
import { FakeCodexEventSource } from "../providers/codex/providerTestFixtures.ts";
import { nodeExecutionHandlers } from "../nodes/nodeExecutor.ts";
import { DesktopContinuationError } from "../providers/codex/desktopContinuationIpc.ts";
import { CodexThreadLifecycleError } from "../providers/codex/threadLifecycle.ts";
import { publicContinuation } from "./sessionContinuationStore.ts";
import { checkAppContract } from "./appContract.ts";
import { codexQueue, codexQueueSupported } from "../providers/codex/codexQueue.ts";
import { codexHeldReason, codexWriterHolder } from "../providers/codex/writerLockHolder.ts";

const directory = useTempDirs("continuations-");
const database = useTestDatabase("continuations-db-");
const id = "019a1111-1111-7111-8111-111111111111";
const key = `codex:${id}`;
async function until(check: () => boolean) {
  for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(5);
  expect(check()).toBe(true);
}

test("owner requires provisioned prefix; legacy tokens never default to local", () => {
  expect(sessionOwner("session-hook:local:1234-abcd")).toBe("local");
  expect(sessionOwner("session-hook:node_a5b972921a13:1234-abcd")).toBe("node_a5b972921a13");
  for (const value of ["064d49ff-0000", "", "session-hook:../x:y", "session-hook:local:"]) expect(sessionOwner(value)).toBeNull();
});

test("cwd validates real paths and rejects symlink escapes", async () => {
  const root = await directory(), outside = await directory();
  await symlink(outside, join(root, "escape"));
  expect(await resolveContinuationPath(root, [root])).toBe(await realpath(root));
  await expect(resolveContinuationPath(join(root, "escape"), [root])).rejects.toThrow("允许范围");
  await expect(resolveContinuationPath("relative", [root])).rejects.toThrow();
});

test("Codex checks native metadata, last task and recent writes across app-server processes", async () => {
  const root = await directory(), home = join(root, "codex"), cwd = join(root, "project");
  await mkdir(join(home, "sessions"), { recursive: true }); await mkdir(cwd);
  const path = join(home, "sessions", "rollout.jsonl");
  const target = { agent: "codex" as const, session_id: id, cwd };
  const meta = JSON.stringify({ type: "session_meta", payload: { id, cwd, instructions: "x".repeat(40_000) } });
  const finished = `${meta}\n${JSON.stringify({ type: "event_msg", payload: { type: "task_complete" } })}\n`;
  await writeFile(path, finished); await utimes(path, 1, 1);
  expect(await verifyNativeCodex(target, { path }, home)).toBe(false);
  await writeFile(path, `${finished}${JSON.stringify({ type: "event_msg", payload: { type: "task_started" } })}\n`); await utimes(path, 1, 1);
  expect(await verifyNativeCodex(target, { path }, home)).toBe(true);
  await writeFile(path, finished);
  expect(await verifyNativeCodex(target, { path }, home)).toBe(true);
  await expect(verifyNativeCodex({ ...target, session_id: crypto.randomUUID() }, { path }, home)).rejects.toThrow("核验");
});

test("native executor reuses app-server resume/start without overriding policy, locks and deduplicates delivery", async () => {
  const cwd = await directory(), stateDir = await directory();
  const calls: Array<{ method: string; params: unknown }> = [];
  const rpc = { request: async (method: string, params: unknown) => {
    calls.push({ method, params });
    if (method === "initialize") return {};
    if (method === "turn/start") return { turn: { id: "turn-native" } };
    return { thread: { id, cwd, name: "test", status: "idle" } };
  } };
  const source = new FakeCodexEventSource();
  const provider = new CodexExecutorProvider(new CodexAdapter(rpc), "", source);
  const options = { providers: () => ({ codex: provider }), stateDir, resolveAllowedPath: (path: string) => resolveContinuationPath(path, [cwd]), verifyCodex: async () => false, startDesktop: async () => null };
  const executor = new NativeSessionContinuationExecutor(options);
  const input = { agent: "codex" as const, session_id: id, cwd, text: "reply only pong", message_id: crypto.randomUUID() };
  const events: ContinuationUpdate[] = [];
  await executor.send(input, value => events.push(value));
  await executor.send(input, value => events.push(value));
  expect(calls.filter(call => call.method === "turn/start")).toHaveLength(1);
  expect(calls.find(call => call.method === "turn/start")?.params).toEqual({ threadId: id, input: [{ type: "text", text: input.text, text_elements: [] }] });
  expect((await executor.inspect(input)).can_reply).toBe(false);
  await expect(executor.send({ ...input, message_id: crypto.randomUUID() }, () => {})).rejects.toThrow("仍在处理");
  expect((await new NativeSessionContinuationExecutor(options).send(input, () => {})).status).toBe("failed");
  source.emit({ provider: "codex", type: "text", text: "pong", session: { provider: "codex", sessionId: id, turnId: "turn-native" } });
  source.emit({ provider: "codex", type: "done", session: { provider: "codex", sessionId: id, turnId: "turn-native" } });
  await until(() => events.some(event => event.status === "completed"));
  expect(events.at(-1)?.text).toBe("pong");
  expect((await executor.inspect(input)).can_reply).toBe(true);
  await provider.stop();
});

test("desktop owner accepts one turn; a fast completion is recovered even before its receipt arrives", async () => {
  const cwd = await realpath(await directory()), stateDir = await directory();
  const sessions = join(cwd, "sessions"), path = join(sessions, "rollout.jsonl");
  await mkdir(sessions);
  await writeFile(path, JSON.stringify({ type: "session_meta", payload: { id, cwd } }) + "\n");
  const turn = crypto.randomUUID();
  const input = { agent: "codex" as const, session_id: id, cwd, text: "test", message_id: crypto.randomUUID() };
  let forwards = 0, resumes = 0;
  const executor = new NativeSessionContinuationExecutor({ stateDir, resolveAllowedPath: realpath,
    providers: () => ({ codex: { codexCredentialHome: cwd, readSession: async () => ({ path, cwd }),
      sendSessionMessage: async () => { resumes++; } } as any }), verifyCodex: async () => false,
    startDesktop: async request => {
      await request.beforeSend!();
      forwards++;
      await appendFile(path, JSON.stringify({ type: "event_msg", payload: { type: "task_complete", turn_id: turn, last_agent_message: "desktop reply" } }) + "\n");
      return { turn_id: turn };
    }
  });
  const updates: ContinuationUpdate[] = [];
  expect(await executor.send(input, update => updates.push(update))).toMatchObject({ status: "running", turn_id: turn });
  await until(() => updates.some(update => update.status === "completed"));
  expect(await executor.send(input, () => {})).toMatchObject({ status: "completed", turn_id: turn, text: "desktop reply" });
  expect([forwards, resumes]).toEqual([1, 0]);
});

test("a lost desktop receipt never falls back, and a native writer conflict names a recovery step", async () => {
  const cwd = await realpath(await directory());
  for (const mode of ["unknown", "conflict"] as const) {
    let resumes = 0;
    const executor = new NativeSessionContinuationExecutor({
      stateDir: await directory(), resolveAllowedPath: realpath, verifyCodex: async () => false,
      providers: () => ({ codex: { readSession: async () => ({ cwd }), sendSessionMessage: async () => {
        resumes++; throw new CodexThreadLifecycleError("thread/resume", new Error("thread-store conflict: already has an active writer"));
      } } as any }),
      startDesktop: async () => {
        if (mode === "unknown") throw new DesktopContinuationError("桌面未确认收件，请先查看电脑上的原会话", true);
        return null;
      }
    });
    const update = await executor.send({ agent: "codex", session_id: id, cwd, text: "test", message_id: crypto.randomUUID() }, () => {});
    expect(update.status).toBe("failed");
    expect(update.reason).toContain(mode === "unknown" ? "请先查看" : `codex resume ${id}`);
    expect(resumes).toBe(mode === "unknown" ? 0 : 1);
    if (mode === "conflict") {
      // 发不进去之后，会话页和卡片仍能重发，但先把原因和可复制的命令摆出来。
      const capability = await executor.inspect({ agent: "codex", session_id: id, cwd });
      expect(capability).toMatchObject({ can_reply: true, busy: false });
      expect(capability.reason).toContain(`codex resume ${id}`);
    }
  }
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

test("executor never resumes over another writer; an App that owns the session takes the turn itself", async () => {
  const cwd = await realpath(await directory());
  const target = { agent: "codex" as const, session_id: id, cwd };
  for (const [holder, owns, expected] of [[null, false, true], ["terminal", false, false], ["app", false, false], ["app", true, true]] as const) {
    let resumes = 0;
    const executor = new NativeSessionContinuationExecutor({
      stateDir: await directory(), resolveAllowedPath: realpath, verifyCodex: async () => false,
      writerHolder: async () => holder, desktopOwns: async () => owns,
      providers: () => ({ codex: { readSession: async () => ({ cwd }), sendSessionMessage: async () => { resumes++; return {}; } } as any }),
      startDesktop: async () => null
    });
    const capability = await executor.inspect(target);
    expect(capability.can_reply).toBe(expected);
    if (!expected) {
      expect(capability.held_by).toBe(holder!);
      const update = await executor.send({ ...target, text: "x", message_id: crypto.randomUUID() }, () => {});
      expect(update).toMatchObject({ status: "failed", reason: codexHeldReason(holder!) });
      expect(resumes).toBe(0);
    }
  }
});

test("writer holder: own app-server children are ignored, Codex.app and terminals are told apart", async () => {
  const home = await directory();
  expect(await codexWriterHolder(id, home)).toBeNull();
  await mkdir(join(home, "thread-writer-locks"), { recursive: true });
  await writeFile(join(home, "thread-writer-locks", `${id}.lock`), "");
  const fake = (processes: Record<number, { ppid: number; command: string }>) => async (cmd: string[]) => {
    if (cmd[0]!.endsWith("lsof")) { const pids = Object.keys(processes); return { code: pids.length ? 0 : 1, out: pids.map(pid => `p${pid}`).join("\n") }; }
    const pid = Number(cmd.at(-1)), info = processes[pid];
    return { code: 0, out: cmd[2] === "ppid=" ? String(info?.ppid ?? 1) : info?.command ?? "" };
  };
  if (!["/usr/sbin/lsof", "/usr/bin/lsof", "/bin/lsof"].some(path => existsSync(path))) return;
  expect(await codexWriterHolder(id, home, fake({}), 100)).toBeNull();
  expect(await codexWriterHolder(id, home, fake({ 200: { ppid: 100, command: "codex app-server" } }), 100)).toBeNull();
  expect(await codexWriterHolder(id, home, fake({ 300: { ppid: 1, command: "/Applications/Codex.app/Contents/Resources/codex app-server" } }), 100)).toBe("app");
  expect(await codexWriterHolder(id, home, fake({ 400: { ppid: 1, command: "codex resume abc" } }), 100)).toBe("terminal");
});

test("an App that holds the session gets the message through codex queue and the matching turn is followed to the end", async () => {
  const cwd = await realpath(await directory()), stateDir = await directory();
  const sessions = join(cwd, "sessions"), path = join(sessions, "rollout.jsonl");
  await mkdir(sessions);
  await writeFile(path, JSON.stringify({ type: "session_meta", payload: { id, cwd } }) + "\n");
  const turn = crypto.randomUUID(), other = crypto.randomUUID();
  const input = { agent: "codex" as const, session_id: id, cwd, text: "接着发 dev", message_id: crypto.randomUUID() };
  const queued: string[] = [];
  let resumes = 0;
  const executor = new NativeSessionContinuationExecutor({ stateDir, resolveAllowedPath: realpath, verifyCodex: async () => false,
    writerHolder: async () => "app", desktopOwns: async () => false, startDesktop: async () => null, queueSupported: async () => true,
    queue: async (_cli, request) => {
      queued.push(request.text);
      const event = (payload: Record<string, unknown>) => JSON.stringify({ type: "event_msg", payload }) + "\n";
      // 你在 App 里先自己说了一句，再轮到排进去的那句。
      await appendFile(path, event({ type: "task_started", turn_id: other }) + event({ type: "user_message", message: "别的事" }) + event({ type: "task_complete", turn_id: other, last_agent_message: "别的回复" })
        + event({ type: "task_started", turn_id: turn }) + event({ type: "user_message", message: request.text }) + event({ type: "task_complete", turn_id: turn, last_agent_message: "已发布" }));
      return { queued_id: "q-1" };
    },
    providers: () => ({ codex: { codexCredentialHome: cwd, codexCli: { path: "codex", env: {} }, readSession: async () => ({ path, cwd }),
      sendSessionMessage: async () => { resumes++; } } as any }) });
  expect(await executor.inspect({ agent: "codex", session_id: id, cwd })).toMatchObject({ can_reply: true });
  const updates: ContinuationUpdate[] = [];
  expect(await executor.send(input, update => updates.push(update))).toMatchObject({ status: "delivered" });
  await until(() => updates.some(update => update.status === "completed"));
  expect(updates.find(update => update.status === "running")?.turn_id).toBe(turn);
  expect(updates.at(-1)).toMatchObject({ status: "completed", text: "已发布", turn_id: turn });
  expect([queued, resumes]).toEqual([["接着发 dev"], 0]);
});

test("a queued message the App never picks up is reported, not left as delivered", async () => {
  const cwd = await realpath(await directory()), stateDir = await directory();
  const sessions = join(cwd, "sessions"), path = join(sessions, "rollout.jsonl");
  await mkdir(sessions);
  await writeFile(path, JSON.stringify({ type: "session_meta", payload: { id, cwd } }) + "\n");
  const executor = new NativeSessionContinuationExecutor({ stateDir, resolveAllowedPath: realpath, verifyCodex: async () => false, queueClaimMs: 50,
    writerHolder: async () => "app", startDesktop: async () => null, queueSupported: async () => true, queue: async () => ({ queued_id: "q" }),
    providers: () => ({ codex: { codexCredentialHome: cwd, codexCli: { path: "codex", env: {} }, readSession: async () => ({ path, cwd }), sendSessionMessage: async () => {} } as any }) });
  const updates: ContinuationUpdate[] = [];
  await executor.send({ agent: "codex", session_id: id, cwd, text: "x", message_id: crypto.randomUUID() }, update => updates.push(update));
  for (let i = 0; i < 400 && !updates.some(update => update.status === "failed"); i++) await Bun.sleep(10);
  expect(updates.at(-1)).toMatchObject({ status: "failed" });
  expect(updates.at(-1)?.reason).toContain("没开始跑");
});

test("codex queue: receipt, pre-queue failure, timeout and unsupported binaries", async () => {
  const cli = { path: "/x/codex", env: {} };
  const exec = (result: { code: number | null; out?: string; err?: string; timedOut?: boolean }) => async (cmd: string[]) => {
    expect(cmd).toEqual(["/x/codex", "queue", "--thread", id, "--message=-n 看一下"]);
    return { out: "", err: "", timedOut: false, ...result };
  };
  expect(await codexQueue(cli, { sessionId: id, text: "-n 看一下" }, exec({ code: 0, out: `Queued message abc for thread ${id}.\n` }))).toEqual({ queued_id: "abc" });
  await expect(codexQueue(cli, { sessionId: id, text: "-n 看一下" }, exec({ code: 2, err: "error: unrecognized subcommand 'queue'" }))).rejects.toMatchObject({ possibleInput: false });
  await expect(codexQueue(cli, { sessionId: id, text: "-n 看一下" }, exec({ code: null, timedOut: true }))).rejects.toMatchObject({ possibleInput: true });
  expect(await codexQueueSupported(undefined)).toBe(false);
  expect(await codexQueueSupported({ path: "/old/codex", env: {} }, async () => ({ code: 2, out: "", err: "unrecognized", timedOut: false }))).toBe(false);
  expect(await codexQueueSupported({ path: "/new/codex", env: {} }, async () => ({ code: 0, out: "--thread <THREAD> --message <TEXT>", err: "", timedOut: false }))).toBe(true);
});
