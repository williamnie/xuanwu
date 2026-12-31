import { expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExecutorProvider, ProviderEvent, ProviderRecoveryInput } from "../../providers/types.ts";
import { codePackage, type Step } from "./code.ts";
import type { ChangeBinding } from "./delivery/changeTypes.ts";
import { coderOf, threadTitles } from "./coders.ts";
import { CodexExecutorProvider } from "../../providers/codex/provider.ts";
import { transcriptTurnUsage } from "../../providers/claude/herdrTranscriptUsage.ts";
import { FakeCodexIssueAdapter } from "../../providers/codex/providerTestFixtures.ts";

/** 考题：老版本的执行层（Codex 走 RPC，Claude 走 herdr）说的话，翻成派活这边要的几样。事件的样子照真的抄。 */
const TOTAL = (input: number, cached: number, output: number) => ({ runEvent: { cost: { usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output } } } });
function fake(id: "codex" | "claude" | "antigravity" | "pi-coding-agent", events: Array<Record<string, unknown>>, more: Partial<ExecutorProvider> = {}, picked: () => { model?: string; effort?: string } = () => ({})) {
  const asked: Array<ProviderRecoveryInput & { how: string }> = [];
  const steps: Step[] = [];
  const play = (how: string) => async (input: ProviderRecoveryInput) => {
    asked.push({ ...input, how });
    setTimeout(() => { for (const event of events) input.onEvent?.({ provider: id, session: { provider: id, sessionId: "s1", turnId: "t1" }, ...event } as ProviderEvent); }, 5);
    return { runId: "r", session: { provider: id, sessionId: "s1", turnId: "t1" } };
  };
  const provider = { id, capabilities: [], run: play("run"), recover: play("recover"), ...more } as unknown as ExecutorProvider;
  const coder = coderOf(provider, picked);
  const start = (job: { mode?: "change" | "look"; thread?: string; model?: string; effort?: string } = {}) => coder.run({ job: "J1", cwd: "/tmp", mode: "change", prompt: "接着\r\n改\u001b", whole: "完整交代", step: one => { steps.push(one); }, ...job });
  return { start, asked, steps, coder };
}
const item = (method: string, one: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ type: "raw", raw: { method, payload: JSON.stringify({ item: one }) }, ...more });
const DONE = { type: "done", status: "completed", raw: { method: "turn/completed" }, runEvent: { terminal: true, outcome: "succeeded" } };

/** 让假的 Codex 走真实的独立评审入口，只有检查静默会话时才拨快钟。 */
async function review(events: Record<string, unknown>[], history?: Record<string, unknown>[]) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "xw-review-response-")));
  try {
    const { coder } = fake("codex", events, history ? {
      readSession: async () => ({ turns: [{ id: "t1", status: "completed", items: history }] }),
    } : {});
    let now = 0, check!: () => void;
    const code = codePackage({ dir: join(home, "state"), home, rules: () => ({}), coders: () => [coder],
      watchClock: { now: () => now, after(ms, fn) { if (ms === 900000) check = fn; return () => {}; } } });
    const { promise, resolve } = Promise.withResolvers<{ ok: boolean; text: string }>();
    code.startReview({
      link: { deliveryId: "d", rev: 1, attemptId: "a", nodeId: "local", jobRef: "J1" },
      candidateId: "c", cwd: home, repository: { root: home, gitDir: home, commonDir: home, objectFormat: "sha1" },
      oid: "a".repeat(40), scope: [], files: [], before: [], requirements: [],
    }, home, "评审这次改动", { id: "J1", task: "评审", log() {}, progress() {}, finish(ok, text) { resolve({ ok, text }); } });
    if (history) { await Bun.sleep(10); now = 900000; check(); }
    return await promise;
  } finally { rmSync(home, { recursive: true, force: true }); }
}

const progress = { type: "agentMessage", text: "我先看看代码", phase: "commentary" };
const answer = (text: string) => item("item/completed", { type: "agentMessage", phase: "final_answer", text });
test("独立评审只有进度、没有最终回复时不能报成功，旧版没有 phase 的完整回复仍可用", async () => {
  expect((await review([item("item/completed", progress), DONE])).ok).toBe(false);
  expect((await review([item("item/completed", progress), answer("  "), DONE])).ok).toBe(false);
  expect(await review([item("item/completed", { type: "agentMessage", text: "没发现问题" }), DONE]))
    .toEqual({ ok: true, text: "没发现问题" });
});

test("独立评审静默后查账，已结束但只有进度或空回复都不能当评审意见", async () => {
  expect((await review([], [progress])).ok).toBe(false);
  expect((await review([], [])).ok).toBe(false);
  expect(await review([], [progress, { type: "agentMessage", phase: "final_answer", text: "发现一个问题" }]))
    .toEqual({ ok: true, text: "发现一个问题" });
});

test("独立评审保留一万六千字，超过时标明省略并留下末尾的结论", async () => {
  const text = "意见" + "证".repeat(15998);
  const full = await review([item("item/completed", progress), answer(text), DONE]);
  expect(full.ok).toBe(true);
  expect(full.text.length).toBe(text.length);
  expect(full.text).toBe(text);
  const long = await review([answer(text + "结论"), DONE]);
  expect(long.ok).toBe(true);
  expect(long.text.length).toBeLessThanOrEqual(16000);
  expect(long.text).toMatch(/^意见[\s\S]*省略[\s\S]*结论$/);
});

test("Codex：说了什么、跑了什么、是哪段对话、用了多少；之前那段对话用掉的不重复算", async () => {
  const { start, steps, asked } = fake("codex", [
    item("item/started", { type: "commandExecution", command: "npm test" }, { type: "tool", command: "npm test" }),
    item("item/completed", { type: "commandExecution", command: "npm test", exitCode: 1 }, { type: "tool", command: "npm test" }),
    item("item/completed", { type: "agentMessage", text: "改好了" }),
    { type: "raw", raw: { method: "thread/tokenUsage/updated", payload: JSON.stringify({ tokenUsage: { last: { inputTokens: 100, cachedInputTokens: 80, outputTokens: 5 } } }) }, ...TOTAL(1100, 880, 55) },
    { type: "raw", raw: { method: "thread/tokenUsage/updated", payload: JSON.stringify({ tokenUsage: { last: { inputTokens: 200, cachedInputTokens: 150, outputTokens: 5 } } }) }, ...TOTAL(1300, 1030, 60) },
    DONE,
  ]);
  await start().done;
  expect(steps).toContainEqual({ thread: "s1" });
  expect(steps).toContainEqual({ command: "npm test" });
  expect(steps).toContainEqual({ ran: { command: "npm test", code: 1 } });
  expect(steps).toContainEqual({ said: "改好了" });
  expect(steps.filter(one => one.used)).toEqual([{ used: { input: 70, cached: 230, output: 10, calls: 1 } }]);
  expect([asked[0].how, asked[0].policy?.nativeSummary.sandbox]).toEqual(["run", "danger-full-access"]);
});

test("Codex 受管改代码和接回原作者补做都给完全访问，调查仍然只读", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "xw-codex-policy-")));
  try {
    const { coder, asked } = fake("codex", [item("item/completed", { type: "agentMessage", text: "完成了" }), DONE]);
    const workers = codePackage({ dir: join(home, "state"), home, rules: () => ({}), coders: () => [coder] }).workers!;
    const run = (id: string, change?: ChangeBinding) => new Promise<void>((resolve, reject) => {
      const worker = workers.find(one => one.name === (change ? "code" : "code_look"))!;
      worker.start({ id, change, args: { project: home }, task: change ? "修复设置页" : "调查设置页", progress() {}, log() {},
        finish(ok, result) { if (ok) resolve(); else reject(new Error(result)); } });
    });
    const first: ChangeBinding = { deliveryId: "d1", rev: 1, attemptId: "a1", nodeId: "本机", limit: "commit",
      before: { root: home, gitDir: home, commonDir: home, head: null, branch: "main", objectFormat: "sha1", dirty: [], hasRemote: false } };
    await run("J1", first);
    await run("J2", { ...first, attemptId: "a2", author: { jobRef: "J1", agent: "codex", thread: "s1" } });
    await run("J3");
    expect(asked.map(one => [one.how, one.policy?.nativeSummary.sandbox, one.policy?.nativeSummary.approvalPolicy])).toEqual([
      ["run", "danger-full-access", "never"], ["recover", "danger-full-access", "never"], ["run", "read-only", "never"],
    ]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("派活没点名模型时，用执行器实际选的模型记账", async () => {
  const { start, steps } = fake("codex", [
    { type: "turn_started", runEvent: { metadata: { model: "gpt-6.2-sol" } } },
    { type: "raw", ...TOTAL(10, 4, 2) }, DONE,
  ]);
  await start().done;
  expect(steps.find(one => one.used)?.used).toMatchObject({ model: "gpt-6.2-sol", input: 6, cached: 4 });
});

test("Claude：最后一句、跑过的命令；终端不认的控制字符去掉", async () => {
  const { start, steps, asked } = fake("claude", [
    { type: "tool", text: "Bash", raw: { method: "herdr/tool" } },
    { ...item("item/completed", { type: "commandExecution", command: "npm test", exitCode: 0 }), type: "tool_result", command: "npm test" },
    { type: "text", text: "要点一下授权", raw: { method: "herdr/permission_request" } },
    { type: "text", text: "修好了", raw: { method: "herdr/text" } },
    { type: "done", raw: { method: "herdr/done" }, runEvent: { terminal: true, outcome: "succeeded", ...TOTAL(100, 90, 5).runEvent } },
  ]);
  await start().done;
  expect(steps.filter(one => one.said)).toEqual([{ said: "修好了" }]);
  expect(steps).toContainEqual({ ran: { command: "npm test", code: 0 } });
  expect(steps).toContainEqual({ used: { input: 10, cached: 90, output: 5, calls: 1 } });
  expect(asked[0].prompt).toBe("接着\n改");
});

test("接着上次的对话走恢复，接不上时有完整交代可用；只查不改的给只读", async () => {
  const { start, asked } = fake("codex", [DONE]);
  await start({ thread: "s0", mode: "look" }).done;
  expect([asked[0].how, asked[0].session.sessionId, asked[0].freshSessionPrompt, asked[0].policy?.nativeSummary.sandbox]).toEqual(["recover", "s0", "完整交代", "read-only"]);
});

test("没成的说得出原因；断一下自己又接上的，等它真的做完", async () => {
  await expect(fake("codex", [{ type: "done", status: "failed", error: "额度用完了", raw: { method: "turn/completed" }, runEvent: { terminal: true, outcome: "failed" } }]).start().done).rejects.toThrow("额度用完了");
  let looked = 0;
  const { start, steps } = fake("codex", [{ type: "error", error: "Reconnecting", raw: { method: "error" }, runEvent: { terminal: true, outcome: "failed", retryable: true } }],
    { readSession: async () => ({ turns: [{ id: "t1", status: ++looked < 2 ? "inProgress" : "completed", items: [{ type: "agentMessage", text: "还是做完了" }] }] }) });
  await start().done;
  expect(steps).toContainEqual({ said: "还是做完了" });
  await expect(fake("claude", [], { run: async () => { throw new Error("herdr 没起来"); } }).start().done).rejects.toThrow("herdr 没起来");
});

test("叫停：把正在跑的那一轮打断；还没开起来就叫停的，一开起来就打断", async () => {
  const cut: string[] = [];
  const interrupt = async ({ session }: { session: { sessionId: string; turnId?: string } }) => { cut.push(`${session.sessionId}/${session.turnId}`); };
  const one = fake("codex", [], { interrupt });
  const going = one.start();
  going.done.catch(() => undefined);
  await Bun.sleep(20);
  await going.stop();
  const cleaned: string[] = [];
  const loose = fake("codex", [], { interrupt, cleanTerminals: async id => { cleaned.push(id); } }).start();
  loose.done.catch(() => undefined);
  await loose.stop();
  expect(cleaned).toEqual(["s1"]); // 它正跑着的命令也结束
  cut.pop();
  const early = fake("codex", [], { interrupt }).start();
  early.done.catch(() => undefined);
  await early.stop();
  expect(cut).toEqual(["s1/t1", "s1/t1"]);
});

test("agy 和 Pi：说的话是一截一截来的，拼成最后一句；叫停也停得下来", async () => {
  const delta = (text: string) => ({ type: "provider.message", text, raw: { method: "item/agentMessage/delta" } });
  const agy = fake("antigravity", [delta("改"), delta("好了"), { ...item("item/completed", { type: "agentMessage" }), text: "改好了" }, { type: "provider.completed", raw: { method: "session/prompt/completed" }, runEvent: { terminal: true, outcome: "succeeded" } }]);
  await agy.start().done;
  expect(agy.steps.filter(one => one.said)).toEqual([{ said: "改好了" }]);
  const pi = fake("pi-coding-agent", [delta("先跑一下"), item("item/completed", { type: "commandExecution", command: "npm test", exitCode: 0 }), delta("都"), delta("过了"), { type: "provider.completed", runEvent: { terminal: true, outcome: "succeeded" } }]);
  await pi.start().done;
  expect(pi.steps.filter(one => one.said)).toEqual([{ said: "先跑一下" }, { said: "都过了" }]);
  expect(pi.steps).toContainEqual({ command: "npm test" });
  let cut = 0;
  const session = { provider: "pi-coding-agent", sessionId: "s1" };
  const long = fake("pi-coding-agent", [], { interrupt: async () => { cut++; }, run: (async ({ onEvent }: ProviderRecoveryInput) => { onEvent?.({ provider: "pi-coding-agent", type: "provider.session_started", session } as ProviderEvent); await Bun.sleep(5000); return { runId: "r", session }; }) as ExecutorProvider["run"] }).start();
  long.done.catch(() => undefined);
  await Bun.sleep(20);
  await long.stop();
  expect(cut).toBe(1);
});

test("这一次写了用哪个模型就用它，没写的照全局设的", async () => {
  const { start, asked } = fake("codex", [DONE], {}, () => ({ model: "平时用的", effort: "medium" }));
  await start().done;
  await start({ model: "gpt-x", effort: "high" }).done;
  await start({ model: "gpt-x", thread: "s0" }).done;
  expect(asked.map(one => [one.model, one.reasoningEffort])).toEqual([["平时用的", "medium"], ["gpt-x", "high"], ["gpt-x", "medium"]]);
});

test("Codex 用真实 Issue 号起名，同号的普通任务不会串名，恢复时保留手改的名字", async () => {
  const titles = threadTitles();
  const open = (id: string) => {
    const adapter = new FakeCodexIssueAdapter();
    const start = adapter.startThread.bind(adapter);
    adapter.startThread = async input => ({ ...await start(input), provider_session_id: id, thread_id: id });
    const provider = new CodexExecutorProvider(adapter, "instructions", undefined, undefined, titles.generate);
    return { adapter, provider, coder: coderOf(provider, () => ({}), titles) };
  };
  const issue = open("issue"), other = open("other");
  const input = { cwd: "/tmp", mode: "change" as const, prompt: "正文里提到 #77", whole: "完整交代", step: () => {} };
  let count = 0, complete!: (value: string) => void;
  const result = new Promise<string>(resolve => { complete = resolve; });
  const run = { ...input, job: "J8", issueId: 134, title: () => { count++; return result; } };
  try {
    issue.coder.run(run);
    other.coder.run({ ...input, job: "J134", title: "玄武 J134：补测试" });
    await Bun.sleep(0);
    expect(issue.adapter.threadName).toBe("Issue #134");
    expect(other.adapter.threadName).toBe("玄武 J134：补测试");
    complete("#134｜修复｜消息重复");
    await Bun.sleep(0);
    expect(issue.adapter.threadName).toBe("#134｜修复｜消息重复");
    issue.adapter.threadName = "我自己起的名字";
    issue.coder.run({ ...run, thread: "issue" });
    await Bun.sleep(0);
    expect([count, issue.adapter.threadName]).toEqual([1, "我自己起的名字"]);
    expect(titles.pending.size).toBe(0);
  } finally { await Promise.all([issue.provider.stop(), other.provider.stop()]); }
});

test("Issue 图片在 Codex 新建和续做时都是原生图片输入，Claude 终端只收带路径的文字", async () => {
  const images = ["/tmp/example.png", "/tmp/example-2.jpg"];
  for (const id of ["codex", "claude", "antigravity"] as const) {
    const lab = fake(id, [DONE]);
    const input = { mode: "change" as const, images };
    await lab.start(input).done;
    await lab.start({ ...input, thread: "s1" }).done;
    for (const ask of lab.asked) expect(ask.images).toEqual(id === "claude" ? undefined : images.map(path => ({ type: "localImage", path, detail: "high" })));
  }
});

test("Codex 默认模型从新开、续聊的响应带到执行事件，不用猜", async () => {
  const { normalizeThreadStartResult, normalizeThreadResult } = await import("../../providers/codex/threadLifecycle.ts");
  const adapter = new FakeCodexIssueAdapter();
  adapter.startThread = async () => normalizeThreadStartResult({ thread: { id: "t1" }, model: "gpt-6.2-sol" });
  adapter.resumeThreadResult = normalizeThreadResult({ thread: { id: "t2" }, model: "gpt-6.2-astra" });
  const provider = new CodexExecutorProvider(adapter, "instructions");
  const events: ProviderEvent[] = [];
  const input = { issueId: 7, projectId: "test", cwd: "/tmp", prompt: "测试", onEvent: (event: ProviderEvent) => events.push(event) };
  try {
    await provider.run(input);
    await provider.recover({ ...input, issueId: 8, session: { provider: provider.id, sessionId: "t2" } });
    expect(events.filter(event => event.type === "provider.session_started").map(event => event.runEvent?.metadata.model)).toEqual(["gpt-6.2-sol", "gpt-6.2-astra"]);
  } finally { await provider.stop(); }
});

test("Claude 本轮汇总里的缓存写入和缓存读都从新输入扣除", async () => {
  const { start, steps } = fake("claude", [{ type: "done", runEvent: {
    ...TOTAL(315, 300, 12).runEvent, terminal: true, outcome: "succeeded",
    metadata: { model: "claude-sonnet-4-6", cache_write_tokens: 10 },
  } }]);
  await start().done;
  expect(steps.find(one => one.used)?.used).toMatchObject({ model: "claude-sonnet-4-6", input: 5, cached: 300, cacheWrite: 10, output: 12 });
});

test("执行器只报总数也保留，不能写成零个 token", async () => {
  const { start, steps } = fake("codex", [{ type: "raw", runEvent: { cost: { usage: { total_tokens: 42 } } } }, DONE]);
  await start({ model: "gpt-6.2-sol" }).done;
  expect(steps.find(one => one.used)?.used).toMatchObject({ model: "gpt-6.2-sol", unsplit: 42 });
});

test("用 Pi 做代码活时，按每条回答带回模型和用量，不把后一次覆盖前一次", async () => {
  const { PiExecutorProvider } = await import("../../providers/pi/provider.ts");
  const { FakePiTransport, waitFor } = await import("../../providers/pi/providerTestFixtures.ts");
  const transport = new FakePiTransport(), provider = new PiExecutorProvider({ transport });
  const steps: Step[] = [];
  const run = coderOf(provider, () => ({})).run({ job: "J7", cwd: "/tmp", prompt: "改", whole: "改", mode: "change", step: one => steps.push(one) });
  await waitFor(() => transport.sent.some(command => command.type === "prompt"));
  for (const input of [21, 30]) transport.pushEvent({ type: "message_end", message: { role: "assistant", provider: "anthropic", model: "claude-sonnet-4-6", usage: { input, cacheRead: 8, cacheWrite: 1, output: 2 } } });
  transport.pushEvent({ type: "agent_settled" });
  await run.done;
  const entries = steps.flatMap(one => one.used ?? []);
  expect(entries.map(one => one.input)).toEqual([21, 30]);
  expect(entries[0]).toMatchObject({ model: "claude-sonnet-4-6", provider: "anthropic", cached: 8, cacheWrite: 1, output: 2 });
});

test("叫停时清理命令失败了一次：再停一次要重新清理，不能因为它已经结束就算停干净", async () => {
  let cleans = 0;
  const { start, asked } = fake("codex", [], {
    interrupt: async ({ session }) => asked[0].onEvent!({ provider: session.provider, session, type: "error", error: "已中断" }),
    cleanTerminals: async () => { if (cleans++ < 2) throw new Error("清理失败"); },
  });
  const run = start();
  run.done.catch(() => undefined);
  await Bun.sleep(20);
  expect([await run.stop(), await run.stop(), await run.stop()]).toEqual([false, false, true]);
  expect(cleans).toBe(3);
});

test("Claude 一轮里换过模型，按模型分开报用量，合起来不多不少", async () => {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-usage-")), file = join(dir, "talk.jsonl");
  const line = (id: string, model: string, input: number, output: number) => JSON.stringify({ type: "assistant", message: { id, model, usage: { input_tokens: input, cache_read_input_tokens: 100, cache_creation_input_tokens: 10, output_tokens: output } } });
  writeFileSync(file, [line("m1", "claude-fable-5", 1, 2), line("m2", "claude-fable-5-1", 3, 4), line("m3", "claude-fable-5", 5, 6),
    JSON.stringify({ type: "assistant", message: { id: "m4", model: "<synthetic>", usage: { input_tokens: 0, output_tokens: 0 } } })].join("\n"));
  try {
    const { cost, metadata } = transcriptTurnUsage(file, 0, { provider: "claude", sessionId: "s1" } as never)!;
    const { start, steps } = fake("claude", [{ type: "done", runEvent: { cost, metadata, terminal: true, outcome: "succeeded" } }]);
    await start().done;
    expect(steps.flatMap(one => one.used ?? [])).toEqual([
      { model: "claude-fable-5", input: 6, cached: 200, cacheWrite: 20, output: 8, calls: 1 },
      { model: "claude-fable-5-1", input: 3, cached: 100, cacheWrite: 10, output: 4, calls: 0 },
    ]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("真的动手之前再问一次准不准：不准就一句话也不说，准了才接着原来的对话说", async () => {
  for (const allowed of [false, true]) {
    const asked: string[] = [];
    const provider = { id: "claude", capabilities: [], run: async () => { asked.push("run"); throw new Error("不该新开"); },
      recover: async (input: ProviderRecoveryInput) => {
        asked.push(input.session.sessionId!);
        setTimeout(() => input.onEvent?.({ provider: "claude", session: { provider: "claude", sessionId: "s1", turnId: "t1" }, ...DONE } as ProviderEvent), 5);
        return { runId: "r", session: { provider: "claude", sessionId: "s1", turnId: "t1" } };
      } } as unknown as ExecutorProvider;
    const run = coderOf(provider, () => ({})).run({ job: "J1", cwd: "/tmp", mode: "change", prompt: "只推这一次", whole: "只推这一次", thread: "s1", step() {},
      beforeContinuation: async () => { asked.push("问"); if (!allowed) throw new Error("批准已经失效"); } });
    if (allowed) await run.done; else await expect(run.done).rejects.toThrow("批准已经失效");
    expect(asked).toEqual(allowed ? ["问", "s1"] : ["问"]);
  }
});

test("Claude 严格续接原任务时，不提供另开会话的兜底交代", async () => {
  const { coder, asked } = fake("claude", [DONE]);
  await coder.run({ job: "J3", thread: "s1", requireExistingSession: true, cwd: "/tmp", mode: "change", prompt: "接着补验", whole: "新开", step() {} }).done;
  expect(asked[0]).toMatchObject({ how: "recover", session: { sessionId: "s1" }, requireExistingSession: true });
  expect(asked[0].freshSessionPrompt).toBeUndefined();
});

test("补验使用已有会话的执行器也不能拿新任务提示兜底", async () => {
  const { coder, asked } = fake("antigravity", [DONE]);
  await coder.run({ job: "J3", thread: "s1", requireExistingSession: true, cwd: "/tmp", mode: "change", prompt: "接着补验", whole: "新开", step() {} }).done;
  expect(asked[0]).toMatchObject({ how: "recover", session: { sessionId: "s1" } });
  expect(asked[0].freshSessionPrompt).toBeUndefined();
});
