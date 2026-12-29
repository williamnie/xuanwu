import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExternalSessionProvider } from "../../../app/sessionContinuationExecutor.ts";
import type { ProviderEvent, SessionMessageInput } from "../../../providers/types.ts";
import { type Hands, openHands } from "../node/hands.ts";
import type { DirectStart } from "./directNode.ts";
import type { Heard } from "./ear.ts";

const id = "11111111-aaaa-4aaa-8aaa-111111111111", other = "22222222-bbbb-4bbb-8bbb-222222222222";
const start = Date.parse("2026-12-29T11:00:00Z");
let root: string, hands: Hands | undefined;
function close() { hands?.closeReviews(); hands?.changes.close(); hands?.closeEffects(); hands = undefined; }
afterEach(() => { close(); if (root) rmSync(root, { recursive: true, force: true }); });

/** 真正走执行端的入口，只把原生 AI 换成假的；家目录、工作区和底账都是这道题自己的。 */
async function fixture(withCodex = false) {
  root = realpathSync(mkdtempSync(join(tmpdir(), "xw-direct-node-")));
  const home = join(root, "home"), cwd = join(home, "网站"), dir = join(home, ".xuanwu-test");
  mkdirSync(cwd, { recursive: true });
  const input: DirectStart = { message_id: crypto.randomUUID(), folder: "~/网站", text: "请检查登录", agent: "antigravity", model: "gemini-test" };
  const calls: Array<{ cwd: string; prompt: string; model?: string }> = [], approvals: unknown[] = [], replies: SessionMessageInput[] = [];
  const block: string[] = [];
  let now = start;
  let emit!: (event: ProviderEvent) => void;
  const modes = { fail: false, synchronous: false, missing: false, ready: true, sleep: undefined as Promise<void> | undefined };
  const provider = (agent: DirectStart["agent"]) => ({
    id: agent, capabilities: [], runtimeStatus: () => ({ ready: modes.ready }),
    listModels: async () => agent === "codex" ? { data: [
      { model: "fast-test", supportedReasoningEfforts: [{ reasoningEffort: "high" }], additionalSpeedTiers: ["fast"], serviceTiers: [] },
      { model: "slow-test", isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "xhigh" }], additionalSpeedTiers: [], serviceTiers: [] },
    ] } : [{ id: "gemini-test", displayName: "测试" }],
    async createNativeSession({ onEvent, ...request }: { cwd: string; prompt: string; model?: string; onEvent: (event: ProviderEvent) => void }) {
      calls.push(request);
      emit = onEvent;
      if (modes.fail) throw new Error("底层失败，不要重复启动");
      if (modes.synchronous) {
        emit({ provider: agent, type: "text", text: "检查完了" });
        emit({ provider: agent, type: "done" });
      }
      return { provider: agent, provider_session_id: modes.missing ? "" : id, thread_id: id, turn_id: "turn-1", id: agent + ":" + id };
    },
    async resolveApproval(key: string, answer: unknown) { approvals.push([key, answer]); },
    async readSession() { return { cwd }; },
    async inspectExternalSession() { return { can_reply: true, delivery: "resume" }; },
    async sendSessionMessage(request: SessionMessageInput) {
      replies.push(request);
      if (modes.sleep) {
        request.onEvent?.({ provider: agent, type: "raw", raw: { method: "approval/requested" }, approvalPrompt: {
          id: "ask-2", tool: "Edit", detail: "等确认", options: [{ id: "yes", kind: "allow_once" }],
        } });
        await modes.sleep;
      }
      request.onEvent?.({ provider: agent, type: "text", text: "接着说完" });
      request.onEvent?.({ provider: agent, type: "done" });
      return { provider: agent, provider_session_id: id, turn_id: "turn-2" };
    },
  } as unknown as ExternalSessionProvider);
  const speakers = { claude: provider("claude"), antigravity: provider("antigravity"), codex: withCodex ? provider("codex") : { id: "codex" } as ExternalSessionProvider };
  async function restart() {
    close();
    hands = await openHands({ dir, home, now: () => now, rules: () => ({ block }), coders: () => [], speakers: () => speakers, isolate: async () => false });
  }
  await restart();
  const ask: Hands["ear"]["ask"] = request => hands!.ear.ask(request);
  const create = (change: Partial<DirectStart> = {}) => ask({ do: "directStart", input: { ...input, ...change } });
  const list = async () => await ask({ do: "list" }) as Heard[];
  const target = { agent: input.agent, session_id: id, cwd };
  return { input, cwd, home, dir, target, calls, replies, approvals, modes, restart, block, ask, create, list,
    event: (event: Omit<ProviderEvent, "provider">) => emit({ provider: input.agent, ...event }), tick: () => now += 1000 };
}

async function until(done: () => Promise<boolean>) {
  for (let i = 0; i < 100; i++) { if (await done()) return; await Bun.sleep(5); }
  throw new Error("没等到回复");
}

test("直聊只列支持新建的 AI，原生会话回执早于记录和 hook 时也能看、等批准、续聊，重启不重发", async () => {
  const o = await fixture(), { message_id } = o.input;
  const available = await o.ask({ do: "directAgents" }) as { agents: Array<{ id: string; models: unknown[] }> };
  expect(available.agents.map(row => row.id).sort()).toEqual(["antigravity", "claude"]);
  expect(available.agents.find(row => row.id === "antigravity")?.models).toMatchObject([{ id: "gemini-test" }]);
  const [first, second] = await Promise.all([o.create(), o.create()]);
  expect(first).toMatchObject({ heard: { id, cwd: o.cwd, busy: true, promptAt: start, title: o.input.text }, update: { message_id, status: "running" } });
  expect(second).toEqual(first);
  expect(o.calls).toEqual([{ cwd: o.cwd, prompt: o.input.text, model: o.input.model }]);
  expect(await o.ask({ do: "inspect", target: o.target })).toMatchObject({ busy: true });
  expect(await o.ask({ do: "read", agent: o.input.agent, id })).toMatchObject([{ user: o.input.text }]);
  o.event({ type: "raw", raw: { method: "approval/requested" }, approvalPrompt: {
    id: "ask-1", tool: "Edit", detail: "改按钮", options: [{ id: "yes", kind: "allow_once" }, { id: "no", kind: "deny" }],
  } });
  expect(await o.ask({ do: "status", message_id })).toMatchObject({ status: "waiting_approval", approval: { id: "ask-1" } });
  const approve = (option: string) => o.ask({ do: "approve", answer: { message_id, approval_id: "ask-1", option } });
  await expect(approve("invalid")).rejects.toThrow();
  await approve("no");
  expect(o.approvals).toEqual([["ask-1", { decision: "deny", option: "no" }]]);
  o.event({ type: "raw", raw: { method: "approval/resolved" } });
  await expect(approve("yes")).rejects.toThrow();
  o.tick();
  o.event({ type: "raw", raw: { method: "item/completed" }, text: "查完了" });
  o.event({ type: "done" });
  expect(await o.ask({ do: "directResult", message_id })).toMatchObject({ update: { status: "completed", text: "查完了" }, heard: { busy: false, stopAt: start + 1000 } });
  await o.restart();
  expect(await o.create()).toMatchObject({ heard: { id }, update: { status: "completed" } });
  await expect(o.create({ text: "改了内容" })).rejects.toThrow();
  expect(o.calls).toHaveLength(1);
  expect(await o.ask({ do: "inspect", target: o.target })).toMatchObject({ can_reply: true });
  o.tick();
  const next = { ...o.target, message_id: crypto.randomUUID(), text: "接着看" };
  expect(await o.ask({ do: "send", input: next, expectedPromptAt: start })).toMatchObject({ message_id: next.message_id });
  await until(async () => !(await o.list())[0].busy);
  expect(o.replies).toHaveLength(1);
  expect(await o.list()).toMatchObject([{ id, busy: false, promptAt: start + 2000 }]);
  expect(await o.ask({ do: "read", agent: o.input.agent, id })).toMatchObject([{ user: o.input.text, assistant: "查完了" }, { user: next.text, assistant: "接着说完" }]);
  o.block.push(o.cwd);
  expect(await o.list()).toEqual([]);
  expect(await o.ask({ do: "read", agent: o.input.agent, id })).toBeNull();
  await expect(o.ask({ do: "send", input: { ...next, message_id: crypto.randomUUID() } })).rejects.toThrow();
});

test("agy 续聊不用等一轮结束才回执，中途能核对并批准；原生文件才写了首句时，回复和下一轮也看得到", async () => {
  const o = await fixture();
  o.modes.synchronous = true;
  await o.create();
  const logs = join(o.home, ".gemini/antigravity-cli/brain", id, ".system_generated/logs");
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(logs, "transcript_full.jsonl"), JSON.stringify({ type: "USER_INPUT", source: "USER_EXPLICIT",
    content: o.input.text, created_at: new Date(start).toISOString() }) + "\n");
  const read = () => o.ask({ do: "read", agent: o.input.agent, id });
  expect(await read()).toMatchObject([{ user: o.input.text, assistant: "检查完了" }]);
  o.tick();
  let release!: () => void;
  o.modes.sleep = new Promise<void>(yes => { release = yes; });
  const input = { ...o.target, message_id: crypto.randomUUID(), text: "再核对" };
  try {
    const result = await Promise.race([o.ask({ do: "send", input }), Bun.sleep(500).then(() => null)]);
    expect(result).toMatchObject({ message_id: input.message_id });
    await until(async () => (await o.ask({ do: "status", message_id: input.message_id }) as { status?: string })?.status === "waiting_approval");
    expect(await o.list()).toMatchObject([{ busy: true }]);
    expect(await read()).toMatchObject([{ user: o.input.text }, { user: input.text }]);
    await o.ask({ do: "approve", answer: { message_id: input.message_id, approval_id: "ask-2", option: "yes" } });
    expect(o.approvals).toEqual([["ask-2", { decision: "approve", option: "yes" }]]);
  } finally { release(); }
  await until(async () => !(await o.list())[0].busy);
  expect(await read()).toMatchObject([{ user: o.input.text }, { user: input.text, assistant: "接着说完" }]);
});

test("首轮和续聊不能共用消息编号，登记保留原模型且不存明文密钥", async () => {
  const o = await fixture();
  const secret = "private-test-value";
  await o.create({ text: "请检查 token=" + secret });
  o.event({ type: "text", text: "password=" + secret });
  o.event({ type: "done" });
  expect(hands!.ear.nativeChat(o.target)).toEqual({ model: o.input.model });
  expect(hands!.ear.nativeChat({ ...o.target, session_id: other })).toBeUndefined();
  expect(hands!.ear.nativeChat({ ...o.target, cwd: o.home })).toBeUndefined();
  const { message_id } = o.input;
  expect(readFileSync(join(o.dir, "remote/direct", message_id + ".json"), "utf8")).not.toContain(secret);
  await expect(o.ask({ do: "send", input: { ...o.target, message_id, text: "换句话" } })).rejects.toThrow();
  expect(o.replies).toHaveLength(0);
});

test("首轮同步答完不会退回运行中，迟到的记录和 hook 不重复，其他程序启动的会话仍隐藏", async () => {
  const o = await fixture();
  o.modes.synchronous = true;
  expect(await o.create({ agent: "claude", model: "sonnet" })).toMatchObject({ heard: { id, busy: false }, update: { status: "completed", text: "检查完了" } });
  const hooks = join(o.home, ".xuanwu/agent-hooks"), logs = join(o.home, ".claude/projects", o.cwd.replace(/[^A-Za-z0-9]/g, "-"));
  for (const path of [hooks, logs]) mkdirSync(path, { recursive: true });
  for (const key of [id, other]) {
    const iso = (sec: number) => new Date(start + sec * 1000).toISOString();
    writeFileSync(join(hooks, "state-claude-" + key + ".json"), JSON.stringify({ session_id: key, cwd: o.cwd, prompt_at: iso(0), stop_at: iso(1) }));
    writeFileSync(join(logs, key + ".jsonl"), [o.input.text, "原生记录"].map((content, i) => {
      const role = i ? "assistant" : "user";
      return JSON.stringify({ type: role, entrypoint: "sdk-cli", timestamp: iso(i), message: { role, content } });
    }).join("\n") + "\n");
  }
  expect(await o.list()).toMatchObject([{ id, said: "原生记录", busy: false }]);
  expect(await o.ask({ do: "read", agent: "claude", id })).toMatchObject([{ user: o.input.text, assistant: "原生记录" }]);
  expect(await o.ask({ do: "read", agent: "claude", id: other })).toBeNull();
});

test("目标路径、模型、程序和首句都在执行端复核，收到请求不等于可以执行", async () => {
  const o = await fixture();
  symlinkSync(o.cwd, join(o.home, "软链"));
  for (const folder of ["~", "/", "~/软链", "~/网站/../网站", "网站", "~/没有", o.dir, join(o.dir, "work")]) {
    await expect(o.create({ folder, message_id: crypto.randomUUID() })).rejects.toThrow();
  }
  for (const bad of [{ text: "  /退出" }, { text: "x\x1b" }, { text: " " }, { model: "未知" }, { model: "bad model" }, { agent: "codex" as const }, { message_id: "../x" }]) {
    await expect(o.create({ message_id: crypto.randomUUID(), ...bad })).rejects.toThrow();
  }
  o.block.push(o.cwd);
  await expect(o.create()).rejects.toThrow();
  expect(o.calls).toHaveLength(0);
});

test("启动失败或没有真实会话 ID 不伪造会话，重启后同号也不重试", async () => {
  const o = await fixture();
  o.modes.fail = true;
  await expect(o.create()).rejects.toThrow();
  o.modes.fail = false;
  await o.restart();
  await expect(o.create()).rejects.toThrow();
  expect(o.calls).toHaveLength(1);
  o.modes.missing = true;
  await expect(o.create({ message_id: crypto.randomUUID() })).rejects.toThrow();
  expect(await o.list()).toEqual([]);
  expect(await o.ask({ do: "directResult", message_id: o.input.message_id })).toBeNull();
  expect(await o.ask({ do: "status", message_id: o.input.message_id })).toMatchObject({ status: "failed" });
});

test("首轮仍在运行时重启，未确认结果不能报成功，也不能自动再开一段", async () => {
  const o = await fixture();
  await o.create();
  await o.restart();
  expect(await o.ask({ do: "directResult", message_id: o.input.message_id })).toMatchObject({ heard: { id, busy: false }, update: { status: "failed" } });
  await o.create();
  expect(o.calls).toHaveLength(1);
});

test("原生记录还没写出时，连续几轮相同的追问也各自保留", async () => {
  const o = await fixture();
  o.modes.synchronous = true;
  await o.create();
  for (const text of ["继续", "继续", "请给结果"]) {
    o.tick();
    await o.ask({ do: "send", input: { ...o.target, text, message_id: crypto.randomUUID() } });
    await until(async () => !(await o.list())[0].busy);
  }
  const turns = await o.ask({ do: "read", agent: o.input.agent, id }) as Array<{ user: string }>;
  expect(turns.map(one => one.user)).toEqual([o.input.text, "继续", "继续", "请给结果"]);
});

test("Codex 首句带思考和 Fast，重启后保留。同号不能换档，非 Codex 和不支持的模型不收", async () => {
  const o = await fixture(true);
  expect(await o.ask({ do: "directAgents" })).toMatchObject({ codexSettings: true });
  const ask = { agent: "codex", model: "fast-test", effort: "high", speed: "fast" } as const;
  o.modes.synchronous = true;
  await o.create(ask);
  expect(o.calls).toEqual([{ cwd: o.cwd, prompt: o.input.text, model: ask.model, reasoningEffort: "high", serviceTier: "priority" }]);
  await o.restart();
  expect(hands!.ear.nativeChat({ ...o.target, agent: "codex" })).toEqual({ model: ask.model, effort: "high", speed: "fast" });
  await o.create(ask);
  await expect(o.create({ ...ask, speed: "standard" })).rejects.toThrow();
  await expect(o.create({ ...ask, effort: undefined })).rejects.toThrow();
  for (const change of [{ model: "slow-test", effort: "low" }, { effort: "low" }, { effort: "" }, { speed: "" },
    { agent: "claude", speed: undefined }, { agent: "antigravity", model: "gemini-test", effort: undefined }] as const) {
    await expect(o.create({ ...ask, ...change, message_id: crypto.randomUUID() } as DirectStart)).rejects.toThrow();
  }
  expect(o.calls).toHaveLength(1);
});

test("关闭 Fast 时明确指定标准速度，不选模型也能传思考强度", async () => {
  const o = await fixture(true);
  await o.create({ agent: "codex", model: undefined, effort: "xhigh", speed: "standard" });
  expect(o.calls).toEqual([{ cwd: o.cwd, prompt: o.input.text, reasoningEffort: "xhigh", serviceTier: "default" }]);
});

test("默认模型的速度和思考也要复核，只有工作台查询时返回自建会话设置", async () => {
  const o = await fixture(true);
  const ask = { agent: "codex", model: undefined } as const;
  await expect(o.create({ ...ask, message_id: crypto.randomUUID(), speed: "fast" })).rejects.toThrow();
  await expect(o.create({ ...ask, message_id: crypto.randomUUID(), effort: "high" })).rejects.toThrow();
  expect(o.calls).toHaveLength(0);
  await o.create({ ...ask, speed: "standard", effort: "low" });
  const target = { ...o.target, agent: "codex" as const };
  expect(await o.ask({ do: "inspect", target, composer: true })).toMatchObject({ directSettings: { speed: "standard", effort: "low" } });
  expect(await o.ask({ do: "inspect", target })).not.toHaveProperty("directSettings");
});
