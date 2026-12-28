import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { appendFile, mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { useTempDirs } from "../testing/harness.ts";
import { NativeSessionContinuationExecutor } from "./sessionContinuationExecutor.ts";
import { resolveContinuationPath } from "./nativeSessionPaths.ts";
import { type ContinuationUpdate } from "./sessionContinuationTypes.ts";
import { CodexAdapter } from "../providers/codex/adapter.ts";
import { CodexExecutorProvider } from "../providers/codex/provider.ts";
import { FakeCodexEventSource } from "../providers/codex/providerTestFixtures.ts";
import { DesktopContinuationError } from "../providers/codex/desktopContinuationIpc.ts";
import { CodexThreadLifecycleError } from "../providers/codex/threadLifecycle.ts";
import { codexQueue, codexQueueSupported } from "../providers/codex/codexQueue.ts";
import { codexHeldReason, codexWriterHolder } from "../providers/codex/writerLockHolder.ts";
import { until } from "../../test-support/sharedFixtures.ts";

const directory = useTempDirs("codex-continuations-");
const id = "019a1111-1111-7111-8111-111111111111";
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

for (const holder of ["app", "terminal"] as const) test(`${holder}: an App that holds the session gets the message through codex queue and the matching turn is followed to the end`, async () => {
  const cwd = await realpath(await directory()), stateDir = await directory();
  const sessions = join(cwd, "sessions"), path = join(sessions, "rollout.jsonl");
  await mkdir(sessions);
  await writeFile(path, JSON.stringify({ type: "session_meta", payload: { id, cwd } }) + "\n");
  const turn = crypto.randomUUID(), other = crypto.randomUUID();
  const input = { agent: "codex" as const, session_id: id, cwd, text: "接着发 dev", message_id: crypto.randomUUID() };
  const queued: string[] = [];
  let resumes = 0;
  const executor = new NativeSessionContinuationExecutor({ stateDir, resolveAllowedPath: realpath, verifyCodex: async () => false,
    writerHolder: async () => holder, desktopOwns: async () => false, startDesktop: async () => null, queueSupported: async () => true,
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

test("指定的模型、思考、Fast 和原机图片只传给本轮 Codex，不改变权限", async () => {
  const cwd = await realpath(await directory());
  const turns: unknown[] = [];
  const provider = new CodexExecutorProvider(new CodexAdapter({ request: async (method, params) => {
    if (method === "initialize") return {};
    if (method === "model/list") return { data: [{ id: "fixture", supportedReasoningEfforts: [{ reasoningEffort: "high" }], additionalSpeedTiers: ["fast"] }] };
    if (method === "turn/start") { turns.push(params); return { turn: { id: "one" } }; }
    return { thread: { id, cwd, name: "test", status: "idle" } };
  } }), "", new FakeCodexEventSource());
  const executor = new NativeSessionContinuationExecutor({ stateDir: await directory(), attachmentWork: cwd, resolveAllowedPath: realpath,
    providers: () => ({ codex: provider }), verifyCodex: async () => false, startDesktop: async () => null, writerHolder: async () => null });
  const target = { agent: "codex" as const, session_id: id, cwd };
  expect(await executor.inspect(target, true)).toMatchObject({ models: [{ id: "fixture", efforts: ["high"], fast: true }] });
  const path = join(cwd, "图.png");
  await writeFile(path, "图片夹具");
  const outside = join(await directory(), "别处.png");
  await writeFile(outside, "不能当作上传的附件");
  expect(await executor.send({ ...target, message_id: crypto.randomUUID(), text: "看图", images: [outside] }, () => {})).toMatchObject({ status: "failed" });
  await executor.send({ ...target, message_id: crypto.randomUUID(), text: "看图", settings: { model: "fixture", effort: "high", speed: "fast" }, images: [path] }, () => {});
  expect(turns).toEqual([{ threadId: id, model: "fixture", effort: "high", serviceTier: "priority",
    input: [{ type: "text", text: "看图", text_elements: [] }, { type: "localImage", path, detail: "high" }] }]);
  await provider.stop();
});

test("只支持原设置的队列不能吞掉选择，Claude 恢复会话收到模型和思考强度", async () => {
  const cwd = await realpath(await directory()), sent: unknown[] = [];
  const provider = { readSession: async () => ({ cwd }), sendSessionMessage: async () => {},
    inspectExternalSession: async () => ({ can_reply: true, delivery: "resume" }),
    sendExternalSessionMessage: async (input: unknown) => { sent.push(input); return {}; } };
  const executor = new NativeSessionContinuationExecutor({ stateDir: await directory(), resolveAllowedPath: realpath,
    providers: () => ({ codex: provider, claude: provider } as any), verifyCodex: async () => false, startDesktop: async () => null,
    writerHolder: async () => "terminal", queueSupported: async () => true, queue: async () => { sent.push("queue"); return { queued_id: "q" }; } });
  const input = { cwd, session_id: id, text: "继续", message_id: crypto.randomUUID() };
  expect(await executor.inspect({ ...input, agent: "codex" }, true)).toMatchObject({ delivery: "live" });
  const blocked = await executor.send({ ...input, agent: "codex", settings: { speed: "standard" } }, () => {});
  expect(blocked).toMatchObject({ status: "failed", reason: expect.stringContaining("只能沿用原设置") });
  await executor.send({ ...input, message_id: crypto.randomUUID(), agent: "claude", settings: { model: "sonnet", effort: "high" } }, () => {});
  expect(sent).toMatchObject([{ model: "sonnet", reasoningEffort: "high", prompt: "继续" }]);
  expect(sent).toHaveLength(1);
});
