import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExecutorProvider, ProviderEvent, ProviderRunInput, SessionRef } from "../../providers/types.ts";
import { PiExecutorProvider } from "../../providers/pi/provider.ts";
import { FakePiTransport, waitFor } from "../../providers/pi/providerTestFixtures.ts";
import { projectQoderMessage } from "../../providers/qoder/events.ts";
import { MINUTE } from "../clock.ts";
import { bench } from "../exam/bench.ts";
import { type Coder, codePackage } from "./code.ts";
import { coderOf } from "./coders.ts";
import { type Board, issuesPackage } from "./issues/issues.ts";

const cleanups: Array<() => void> = [];
afterEach(() => { for (const clean of cleanups.splice(0).reverse()) clean(); });
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-watch-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

// 真看板、真派活，只换钟和代码 AI。拨钟时让每个到期的检查都跑完。
async function open(then?: "push" | "deploy", other?: Coder) {
  const dir = temp(), project = mkdtempSync(join(dir, "项目"));
  let now = Date.now(), stops = 0, sure = true;
  const timers = new Map<() => void, number>();
  const watchClock = { now: () => now, after(ms: number, fn: () => void) {
    timers.set(fn, now + ms);
    return () => { timers.delete(fn); };
  } };
  const runs: Array<Parameters<Coder["run"]>[0] & { end(): void }> = [];
  const fake: Coder = { id: "codex", name: "Codex", run(input) {
    const { promise, resolve } = Promise.withResolvers<void>();
    runs.push({ ...input, end: resolve });
    input.step({ thread: "原对话", said: "正在核对清单" });
    return { done: promise, async stop() { stops++; if (sure) resolve(); return sure; } };
  } };
  const code = codePackage({ dir: join(dir, "code"), home: dir, rules: () => ({}), coders: () => [other ?? fake], watchClock });
  const issues = issuesPackage({ dir, now: watchClock.now, home: () => dir, own: () => undefined });
  const lab = await bench({ packages: [code, issues] });
  cleanups.push(() => lab.dispose());
  await issues.outside!({ act: "create", by: "Codex", session: "s", issues: [1, 2].map(i => ({
    key: "k" + i, machine: "本机", project, title: "第" + i + "件", body: "修好\n## 验收标准\n测过", ...(i === 1 && then ? { then } : {}),
  })) } as never, "本机");
  await issues.page!.press({ act: "move", issues: [1, 2], to: "queued" });
  await lab.settle();
  if (then) await lab.pass(6); // 推送和上线要先过看板的倒计时
  expect(lab.core.jobs.state(1)?.state).toBe("running");
  const pass = async (minutes: number) => {
    const end = now + minutes * MINUTE;
    for (;;) {
      const first = [...timers].sort((a, b) => a[1] - b[1])[0];
      if (!first || first[1] > end) break;
      now = first[1];
      timers.delete(first[0]);
      first[0]();
      await lab.settle();
    }
    now = end;
    await lab.settle();
  };
  const card = (id = 1) => (issues.page!.view() as Board).issues.find(one => one.id === id)!;
  return { runs, card, pass, code, reboot: () => lab.reboot(), stops: () => stops, unsure: () => { sure = false; }, sure: () => { sure = true; }, halt: () => lab.core.jobs.stop(1), next: () => lab.pass(60), job: () => lab.core.jobs.state(1)! };
}

test("静默满 15 分钟才停，原对话重来一次成功，迟到的旧事件不串单", async () => {
  const l = await open();
  await l.pass(14);
  expect(l.stops()).toBe(0);
  await l.pass(1);
  expect(l.runs.map(r => [r.job, r.thread])).toEqual([["J1", undefined], ["J1", "原对话"]]);
  l.runs[1].step({ said: "修好了" });
  l.runs[0].step({ said: "迟到的旧话" });
  l.runs[1].end();
  await l.pass(30);
  expect(l.job().state).toBe("done");
  expect(l.job().result).toContain("修好了");
  expect(l.stops()).toBe(1);
});

test("又卡住就写明停在哪，放到等你，同项目下一件开工", async () => {
  const l = await open();
  await l.pass(30);
  expect(l.card().status).toBe("needs_user");
  expect(l.card().note).toContain("核对清单");
  expect(l.card(2).running).toBe(true);
  expect(l.runs.map(r => r.issueId)).toEqual([1, 1, 2]);
});

for (const then of ["push", "deploy"] as const) test(then + " 卡住不自动重做", async () => {
  const l = await open(then);
  await l.pass(15);
  expect(l.card().status).toBe("needs_user");
  expect(l.runs.map(r => r.issueId)).toEqual([1, 2]);
});

test("停不干净，既不重试也不放行", async () => {
  const l = await open();
  l.unsure();
  await l.pass(31);
  expect(l.stops()).toBeGreaterThan(0);
  expect(l.runs).toHaveLength(1);
  expect(l.card(2).status).toBe("queued");
  expect(l.code.busy()).toBe(1);
});

for (const [how, minutes] of [["它自己退出了", 0], ["过一会儿再停一次才停住", 2]] as const) test(`叫停时没确认停下，${how}：不用重启玄武就放行`, async () => {
  const l = await open();
  l.unsure();
  expect(await l.halt()).toContain("未确认");
  await l.pass(3);
  expect(l.code.busy()).toBe(1);
  expect(l.runs).toHaveLength(1);
  l.sure();
  if (!minutes) l.runs[0].end();
  await l.pass(minutes);
  await l.next();
  expect(l.runs.map(run => run.issueId)).toEqual([1, 2]);
  expect(l.job().state).toBe("stopped");
});

test("卡住时没停干净，后来停住了，照样接着原来的对话再试一次", async () => {
  const l = await open();
  l.unsure();
  await l.pass(16);
  expect(l.runs).toHaveLength(1);
  l.sure();
  await l.pass(2);
  expect(l.runs.map(run => run.thread)).toEqual([undefined, "原对话"]);
});

test("并行的同名命令还有一个没跑完，半小时没输出也不停，等人点也不停", async () => {
  const l = await open(), { step } = l.runs[0];
  const command = "bun test";
  step({ command }); step({ command }); step({ ran: { command, code: 0 } });
  await l.pass(30);
  step({ ran: { command, code: 0 } }); step({ stuck: "在等你点" });
  await l.pass(30);
  expect(l.stops()).toBe(0);
  step({ said: "接着做" });
  await l.pass(15);
  expect(l.stops()).toBe(1);
});

test("重复失败、40 条命令没改文件只标在看板上，同一条成功、文件变化后消除", async () => {
  const l = await open(), { step } = l.runs[0];
  await l.pass(10);
  step({ said: "在查" });
  await l.pass(10);
  for (let i = 0; i < 4; i++) step({ ran: { command: i % 2 ? "bun test" : "bun  test", code: 1 } });
  expect(l.card().note).toContain("4 次");
  step({ ran: { command: "bun test", code: 0 } });
  expect(l.card().note).not.toContain("4 次");
  for (let i = 0; i < 35; i++) step({ ran: { command: "ls", code: 0 } });
  expect(l.card().note).toContain("40 条");
  step({ changed: true });
  expect(l.card().note).not.toContain("40 条");
  expect(l.stops()).toBe(0);
  expect(l.card().running).toBe(true);
});

async function providerLab(id: "codex" | "claude" | "qoder" | "antigravity", readSession: NonNullable<ExecutorProvider["readSession"]>, sessionId = "s") {
  let emit!: (event: Partial<ProviderEvent>) => void, stops = 0;
  const session: SessionRef = { provider: id, sessionId, turnId: "t" };
  const run = async (input: ProviderRunInput) => {
    emit = event => input.onEvent!({ provider: id, type: "raw", session, ...event });
    return { session, runId: "r" };
  };
  const provider: ExecutorProvider = { id, capabilities: [], run, recover: run, readSession, async interrupt() { stops++; } };
  return { ...await open(undefined, coderOf(provider, () => ({}))), emit, cuts: () => stops };
}

test("Claude 漏了结束消息，从会话拿到完成结果，不打断不重做", async () => {
  const l = await providerLab("claude", async () => ({ isRunning: false, status: "idle", turns: [{ id: "消息编号", items: [{ type: "agentMessage", text: "验过了" }] }] }));
  await l.pass(15);
  expect(l.job().state).toBe("done");
  expect(l.job().result).toContain("验过了");
  expect(l.cuts()).toBe(0);
});

test("Codex 记录已完成，RPC 还显示在跑，也按完成收尾", async () => {
  const id = "01a25ddd-7b51-7210-af0c-e4b5f5712133", home = temp(), old = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  cleanups.push(() => { if (old === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = old; });
  const dir = join(home, "sessions/2026/12/10");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "rollout-" + id + ".jsonl");
  writeFileSync(file, JSON.stringify({ type: "event_msg", payload: { type: "task_complete", turn_id: "t" } }));
  utimesSync(file, 1, 1);
  const l = await providerLab("codex", async () => ({ turns: [{ id: "t", status: "inProgress", items: [{ type: "agentMessage", text: "全部通过" }] }] }), id);
  await l.pass(15);
  expect(l.job().state).toBe("done");
  expect(l.job().result).toContain("全部通过");
  expect(l.cuts()).toBe(0);
});

test("原始事件也算动静，查会话时来了新消息就撤回判断，等额度或授权不打断", async () => {
  let reads = 0;
  const l = await providerLab("claude", async () => {
    reads++;
    if (reads === 1) l.emit({ type: "provider.message", text: "还在做" });
    return { status: reads === 2 ? "waiting_quota" : "running" };
  });
  await l.pass(14);
  l.emit({ raw: { method: "heartbeat" } });
  await l.pass(14);
  expect(reads).toBe(0);
  await l.pass(16);
  expect(reads).toBe(2);
  l.emit({ raw: { method: "herdr/permission_request" } });
  await l.pass(16);
  expect(l.cuts()).toBe(0);
});

test("Codex 会话里上一轮成功不算这轮成功，当前轮失败照实带回", async () => {
  const l = await providerLab("codex", async () => ({ turns: [
    { id: "t", status: "failed", error: { message: "本轮请求被拒绝" }, items: [] },
    { id: "old", status: "completed", items: [{ type: "agentMessage", text: "旧回复" }] },
  ] }));
  await l.pass(15);
  expect(l.job().state).toBe("failed");
  expect(l.job().result).toContain("本轮请求被拒绝");
  expect(l.cuts()).toBe(0);
});

test("只收到命令开始，读会话发现命令还在跑，半小时没输出也不打断", async () => {
  const l = await providerLab("codex", async () => ({ turns: [
    { id: "t", status: "inProgress", items: [{ type: "commandExecution", status: "inProgress", command: "bun test" }] },
  ] }));
  l.emit({ raw: { method: "item/started", payload: { item: { type: "commandExecution", id: "c", command: "bun test" } } } });
  await l.pass(30);
  expect(l.job().state).toBe("running");
  expect(l.cuts()).toBe(0);
});

test("收到中断回执后清理命令失败，不能因为 done 先到了就重试或放行", async () => {
  let emit!: (event: ProviderEvent) => void, starts = 0, cuts = 0;
  const session: SessionRef = { provider: "codex", sessionId: "s", turnId: "t" };
  const provider: ExecutorProvider = {
    id: "codex", capabilities: [],
    async run(input) { starts++; emit = input.onEvent!; return { session, runId: "r" }; },
    async interrupt() { cuts++; emit({ provider: "codex", session, type: "error", error: "已中断" }); },
    async cleanTerminals() { throw new Error("清理失败"); },
  };
  const l = await open(undefined, coderOf(provider, () => ({})));
  await l.pass(30);
  expect([starts, cuts, l.code.busy()]).toEqual([1, 1, 1]);
  expect(l.card(2).status).toBe("queued");
  expect(l.card().note).toContain("停干净");
});

test("上一次自动续做后重启，还是只能试这一次", async () => {
  const l = await open();
  await l.pass(15);
  await l.reboot();
  await l.pass(15);
  expect(l.runs.map(r => r.issueId)).toEqual([1, 1, 1, 2]);
  expect(l.card().status).toBe("needs_user");
});

test("叫停没给确认时要等进程真的退出，期间不重派", async () => {
  const exit = Promise.withResolvers<void>();
  let runs = 0;
  const l = await open(undefined, { id: "claude", name: "Claude", run({ step }) {
    runs++;
    step({ thread: "原对话" });
    return { done: exit.promise, async stop() {} };
  } });
  await l.pass(15);
  expect(runs).toBe(1);
  expect(l.card(2).status).toBe("queued");
  exit.resolve();
  await l.pass(0);
  expect(runs).toBe(2);
});

test("旧失败滑出 20 分钟窗口，只有文字进展也要去掉标记", async () => {
  const l = await open(), { step } = l.runs[0];
  for (let i = 0; i < 4; i++) step({ ran: { command: "bun test", code: 1 } });
  await l.pass(12);
  step({ said: "继续" });
  await l.pass(8);
  expect(l.card().note).toContain("4 次");
  await l.pass(1);
  step({ said: "还在查" });
  expect(l.card().note).not.toContain("4 次");
  expect(l.stops()).toBe(0);
});

test("会话查询失败不是卡死证据，读到命令在跑也不打断，命令结束后再查", async () => {
  let reads = 0;
  const l = await providerLab("antigravity", async () => {
    if (!reads++) throw new Error("读取超时");
    return { isRunning: true, running_command: reads === 2 };
  });
  await l.pass(30);
  expect([reads, l.cuts()]).toEqual([2, 0]);
  l.emit({ type: "text", text: "接着做" });
  await l.pass(15);
  expect(l.cuts()).toBe(1);
  l.emit({ type: "error", error: "中断" });
});

test("Pi 已收到 Bash 开始而历史还没写入，保护静默长命令，结束后正常交差", async () => {
  const transport = new FakePiTransport();
  const pi = new PiExecutorProvider({ transport, command: "fake-pi-for-test", sessionFunctions: {
    async resolve() { return "/tmp/fixture"; },
    read() { return { id: "pi-session-1", name: "", cwd: "/tmp", createdAt: 10, updatedAt: 20, entries: [] }; },
  } });
  const l = await open(undefined, coderOf(pi, () => ({})));
  await waitFor(() => transport.sent.some(item => item.type === "prompt"));
  transport.pushEvent({ type: "tool_execution_start", toolName: "bash", toolCallId: "c", args: { command: "bun test" } });
  await l.pass(30);
  expect(transport.sent.some(item => item.type === "abort")).toBe(false);
  expect(l.card().note).toContain("bun test");
  transport.pushEvent({ type: "tool_execution_end", toolName: "bash", toolCallId: "c", isError: false });
  transport.pushEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "测完了" } });
  transport.pushEvent({ type: "agent_settled" });
  await l.pass(0);
  expect(l.job().state).toBe("done");
});

test("Qoder 的 Bash 调用本身写着 completed，要等同编号的结果，最终 result 直接交差", async () => {
  const l = await providerLab("qoder", async () => ({ isRunning: true, turns: [
    { id: "u", items: [{ type: "commandExecution", command: "bun test", status: "completed", id: "bash-1" }] },
  ] }));
  await l.pass(30);
  expect(l.cuts()).toBe(0);
  l.emit(projectQoderMessage({ type: "result", subtype: "success", is_error: false, result: "修改完成", session_id: "s", uuid: "r" } as never, { invocationRef: "inv" }));
  await l.pass(0);
  expect(l.job().state).toBe("done");
  expect(l.job().result).toContain("修改完成");
});

test("Claude 从 blocked 回到 idle 只解除等待，没报完成也没进展才按卡住处理", async () => {
  const l = await providerLab("claude", async () => ({ status: "running" }));
  l.emit({ status: "blocked", raw: { method: "herdr/status" } });
  await l.pass(30);
  expect(l.cuts()).toBe(0);
  l.emit({ status: "idle", raw: { method: "herdr/status" } });
  await l.pass(15);
  expect(l.cuts()).toBe(1);
});

test("Qoder 正在执行 Bash，即使历史还没跟上也不能停", async () => {
  const l = await providerLab("qoder", async () => ({ isRunning: true, turns: [] }));
  l.emit(projectQoderMessage({ type: "assistant", session_id: "s", message: { content: [
    { type: "tool_use", name: "Bash", id: "slow", input: { command: "bun test" } },
  ] } } as never, { invocationRef: "inv" }));
  await l.pass(30);
  expect(l.cuts()).toBe(0);
  l.emit(projectQoderMessage({ type: "user", session_id: "s", tool_use_result: {}, message: { content: [
    { type: "tool_result", tool_use_id: "slow", content: "结束" },
  ] } } as never, { invocationRef: "inv" }));
  await l.pass(15);
  expect(l.cuts()).toBe(1);
  l.emit({ type: "error", error: "中断" });
});

test("Codex 正在执行动态命令，暂时读不到这一轮也不停", async () => {
  const l = await providerLab("codex", async () => ({ turns: [] }));
  const item = { type: "dynamicToolCall", id: "dyn", tool: "exec" };
  l.emit({ raw: { method: "item/started", payload: { item } } });
  await l.pass(30);
  expect(l.cuts()).toBe(0);
  l.emit({ raw: { method: "item/completed", payload: { item } } });
  await l.pass(15);
  expect(l.cuts()).toBe(1);
});
