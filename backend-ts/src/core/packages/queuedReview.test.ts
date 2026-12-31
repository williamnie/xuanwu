import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodexThreadLifecycleError } from "../../providers/codex/threadLifecycle.ts";
import type { ExecutorProvider } from "../../providers/types.ts";
import { coderOf } from "./coders.ts";
import type { Coder, Step } from "./code.ts";

const thread = "11111111-2222-7333-8444-555555555555", prompt = "接着上次只读复核一下。重扫修好了吗？";
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const row = (type: string, payload: object) => JSON.stringify({ type, payload }) + "\n";
const event = (type: string, turn_id: string, fields = {}) => row("event_msg", { type, turn_id, ...fields });
const answer = (text: string, turn_id: string, phase = "final_answer") => row("response_item", {
  type: "message", role: "assistant", phase, content: [{ type: "output_text", text }], internal_chat_message_metadata_passthrough: { turn_id },
});
const user = (turn_id: string, text = prompt) => row("response_item", {
  type: "message", role: "user", content: [{ type: "input_text", text }], internal_chat_message_metadata_passthrough: { turn_id },
});
type Args = Parameters<Coder["run"]>[0];

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "xw-queue-review-")));
  roots.push(root);
  mkdirSync(join(root, "sessions"));
  const path = join(root, "sessions", "rollout-" + thread + ".jsonl"), calls = join(root, "calls");
  const cli = join(root, "codex"), reply = join(root, "reply");
  writeFileSync(cli, `#!/bin/sh
set -eu
test "$1" = queue
if test "$2" = --help; then echo "--thread --message"; exit 0; fi
test "$CODEX_HOME" = "$FAKE_HOME"
printf '%s\\n' "$@" >> "$FAKE_HOME/calls"
cat "$FAKE_HOME/reply" >> "$FAKE_HOME/sessions/rollout-${thread}.jsonl"
echo "Queued message q123 for thread ${thread}."
`, { mode: 0o700 });
  const context = (turn_id: string, type = "read-only", cwd = root) => row("turn_context", {
    cwd, turn_id, sandbox_policy: { type }, approval_policy: "never",
  });
  const prior = (type = "read-only", cwd = root) => row("session_meta", { id: thread, cwd: root }) +
    event("task_started", "old") + context("old", type, cwd) + user("old") + answer("旧意见", "old") + event("task_complete", "old");
  writeFileSync(path, prior());
  const fresh = (type = "read-only") => event("task_started", "new") + context("new", type) + user("new");
  const complete = answer("复核完成。", "new") + event("task_complete", "new", { last_agent_message: "复核完成。" });
  writeFileSync(reply, fresh() + complete);
  const lock = (method = "thread/resume", tid = thread) => new CodexThreadLifecycleError(method,
    new Error("codex rpc -32600: thread " + tid + " already has an active writer"));
  const steps: Step[] = [];
  let interrupts = 0;
  const launch = (override: Partial<Args> = {}, error: Error = lock(), detail = {}) => {
    const provider = {
      id: "codex", codexCli: { path: cli, env: { FAKE_HOME: root } }, codexCredentialHome: root,
      readSession: async () => ({ path, provider_session_id: thread, cwd: root, ...detail }),
      async recover() { throw error; },
      interrupt() { interrupts++; }, cleanTerminals() { interrupts++; },
    } as unknown as ExecutorProvider;
    return coderOf(provider, () => ({})).run({ cwd: root, job: "J1", mode: "look", review: true, thread,
      prompt, whole: "别重发", requireExistingSession: true, step: one => steps.push(one), ...override });
  };
  return { root, reply, path, prior, launch, lock, steps, fresh, complete, context, interrupts: () => interrupts,
    calls: () => existsSync(calls) ? readFileSync(calls, "utf8") : "" };
}

test("桌面持有写锁，严格只读补验只入队一次，按本轮输入、真实 turnId 和最终原话验收", async () => {
  const f = fixture();
  writeFileSync(f.reply, f.fresh() + answer("还在看", "new", "commentary") + f.complete);
  await f.launch().done;
  expect(f.calls()).toBe(`queue\n--thread\n${thread}\n--message=${prompt}\n`);
  expect(f.steps.filter(one => one.thread)).toEqual([{ thread }]);
  expect(f.steps.filter(one => one.said)).toEqual([{ said: "复核完成。" }]);
});

test("桌面只报 item_completed 时，排除旧回复、旁边的对话和随后同一句追问的回复", async () => {
  const f = fixture();
  const item = (type: string, text: string, phase?: string) => event("item_completed", "new", {
    thread_id: thread, item: { type, phase, content: [{ type: type === "UserMessage" ? "text" : "Text", text }] },
  });
  writeFileSync(f.reply,
    event("task_started", "other") + f.context("other") + user("other", "另问的问题") + answer("旁边的回复", "other") + event("task_complete", "other") +
    event("task_started", "new") + f.context("new") + item("UserMessage", prompt) + item("AgentMessage", "本轮的回复", "final_answer") +
    event("task_complete", "new") + event("task_started", "next") + f.context("next") + user("next") + answer("后续回复", "next") + event("task_complete", "next"));
  await f.launch().done;
  expect(f.steps.filter(one => one.said)).toEqual([{ said: "本轮的回复" }]);
});

test("仅允许严格评审在准确的 thread/resume 写锁错误后入队，不重复投递其他失败", async () => {
  const f = fixture();
  for (const args of [{ review: false }, { mode: "change" as const }, { requireExistingSession: false }])
    await expect(f.launch(args).done).rejects.toThrow();
  for (const error of [f.lock("turn/start"), f.lock("thread/resume", "other"), new Error("already has an active writer")])
    await expect(f.launch({}, error).done).rejects.toThrow();
  expect(f.calls()).toBe("");
});

test("原评审历史不是只读、目录变化、尚未结束、身份错位时都不得发送", async () => {
  const f = fixture();
  for (const history of [f.prior("workspace-write"), f.prior("read-only", "/elsewhere"), f.prior() + event("task_started", "busy"),
    f.prior() + event("thread_settings_applied", "old", { thread_id: thread,
      thread_settings: { cwd: f.root, approval_policy: "never", sandbox_policy: { type: "workspace-write" } } })]) {
    writeFileSync(f.path, history);
    await expect(f.launch().done).rejects.toThrow();
  }
  writeFileSync(f.path, f.prior());
  await expect(f.launch({}, f.lock(), { provider_session_id: "other" }).done).rejects.toThrow();
  expect(f.calls()).toBe("");
});

test("只入队不等于完成，拒收可写轮、串轮、空回复和只有进度的回执", async () => {
  for (const transcript of [
    (f: ReturnType<typeof fixture>) => f.fresh("workspace-write") + f.complete,
    (f: ReturnType<typeof fixture>) => f.prior(),
    (f: ReturnType<typeof fixture>) => event("task_started", "new") + f.context("new") + user("old") + f.complete,
    (f: ReturnType<typeof fixture>) => event("task_started", "new") + user("new") + f.complete,
    (f: ReturnType<typeof fixture>) => f.fresh() + answer("串轮", "other") + event("task_complete", "new"),
    (f: ReturnType<typeof fixture>) => f.fresh() + answer("还没做完", "new", "commentary") + event("task_complete", "new"),
    (f: ReturnType<typeof fixture>) => f.fresh() + event("turn_aborted", "new"),
  ]) {
    const f = fixture();
    writeFileSync(f.reply, transcript(f));
    await expect(f.launch().done).rejects.toThrow();
    expect(f.calls().match(/--thread/g)).toHaveLength(1);
    expect(f.steps.filter(one => one.said)).toHaveLength(0);
  }
});

test("桌面补验未确认时叫停，不中断其它客户端、不清理其终端、不误报已停止", async () => {
  const f = fixture();
  writeFileSync(f.reply, "");
  const run = f.launch();
  const caught = run.done.catch(() => {});
  for (let i = 0; i < 80 && !f.calls(); i++) await Bun.sleep(10);
  expect(f.calls()).toContain("--thread");
  expect(await run.stop()).toBe(false);
  await caught;
  expect(f.interrupts()).toBe(0);
});

test("入队成功但命令回执格式改变，只查原轮次，不能丢掉已经收到的意见", async () => {
  const f = fixture(), cli = join(f.root, "codex");
  writeFileSync(cli, readFileSync(cli, "utf8").replace("Queued message", "Enqueued"));
  await f.launch().done;
  expect(f.calls().match(/--thread/g)).toHaveLength(1);
  expect(f.steps.filter(one => one.said)).toEqual([{ said: "复核完成。" }]);
});
