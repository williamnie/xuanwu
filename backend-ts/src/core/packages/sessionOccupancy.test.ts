import { afterEach, beforeEach, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Devices } from "../app/devices.ts";
import { openHands, type Hands } from "./node/hands.ts";
import { HERE, Nodes } from "./node/nodes.ts";

// 从真实的会话钩子格式一路验到看板调用的 own，不能通过把会话整体报成空闲来消除占用。
let home: string, repo: string, clock: number, hands: Hands, nodes: Nodes;
const id = { codex: "01a2a1c7-87c5-7e23-b056-43fb3a0ced27", claude: "11111111-aaaa-4aaa-8aaa-111111111111", antigravity: "0113cde1-569c-4e3f-8cad-965bbe7ce253" };
const iso = (at = clock) => new Date(at).toISOString();
function session(agent: keyof typeof id = "codex") {
  const key = id[agent];
  const file = join(home, agent === "codex" ? ".codex/sessions/2026/12/22/rollout-" + key + ".jsonl"
    : agent === "claude" ? ".claude/projects/-project/" + key + ".jsonl"
    : ".gemini/antigravity-cli/brain/" + key + "/.system_generated/logs/transcript_full.jsonl");
  mkdirSync(dirname(file), { recursive: true });
  const hook = join(home, ".xuanwu/agent-hooks/state-" + agent + "-" + key + ".json");
  const start = (at = clock) => writeFileSync(hook, JSON.stringify({ session_id: key, cwd: repo, prompt_at: iso(at) }));
  start();
  const append = (row: object) => {
    appendFileSync(file, JSON.stringify({ timestamp: iso(), created_at: iso(), ...row }) + "\n");
    utimesSync(file, new Date(clock), new Date(clock));
  };
  const item = (item: object) => append({ type: "event_msg", payload: { type: "item_completed", item } });
  const cmd = (command: string) => item({ type: "CommandExecution", cwd: repo, command: ["/bin/zsh", "-lc", command], status: "completed", exit_code: 0 });
  return { append, start, item, cmd };
}
const owner = () => nodes.own(HERE, repo)?.id;

beforeEach(async () => {
  clock = Date.now();
  home = realpathSync(mkdtempSync(join(tmpdir(), "xw-occupancy-")));
  mkdirSync(join(home, ".xuanwu/agent-hooks"), { recursive: true });
  repo = join(home, "project");
  mkdirSync(repo);
  const dir = join(home, "node"), now = () => clock, rules = () => ({});
  hands = await openHands({ dir, home, now, rules, coders: () => [], isolate: async () => false });
  nodes = new Nodes({ dir, devices: new Devices(dir, { now }), hands, rules, used() {}, changed() {} });
});
afterEach(() => { nodes.close(); hands.closeReviews(); rmSync(home, { recursive: true, force: true }); });

test("持续监控看板、看 Git、轮询和引用补丁只算会话活跃，不锁仓库", () => {
  const { append, cmd, item } = session();
  append({ type: "turn_context", payload: { sandbox_policy: { type: "danger-full-access" } } });
  append({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "解释 git commit 和 apply_patch" }] } });
  cmd("git --no-optional-locks status -sb; git log -1; node ~/.agents/skills/xuanwu/scripts/issue.mjs list");
  cmd("chrome-use --session check eval '(async()=>{const s=await fetch(\"/api/state\");return s.items.filter(i=>i.id>46)})()'");
  cmd("cd src; rg -n 'writeFileSync|git add|apply_patch' . | head -12");
  cmd("git diff --check 2>/dev/null; git status >/dev/null");
  item({ type: "CommandExecution", command: ["git", "diff"], aggregated_output: "git add .; git commit; echo hi > app.ts" });
  append({ type: "response_item", payload: { type: "function_call", name: "write_stdin", arguments: '{"session_id":1,"chars":""}' } });
  expect(hands.about().sessions.join(" ")).toContain("正在干活");
  expect(owner()).toBeUndefined();
});

test("只读轮次不承接旧会话的写入，真实的新补丁仍挡住排队，结束立即释放", () => {
  const { append, item, start } = session();
  item({ type: "FileChange", status: "completed", changes: { [join(repo, "a.ts")]: { type: "update" } } });
  expect(owner()).toBe(id.codex);
  clock += 1000;
  start();
  append({ type: "turn_context", payload: { sandbox_policy: { type: "read-only" } } });
  append({ type: "response_item", payload: { type: "function_call", name: "exec_command", arguments: '{"cmd":"git add file"}' } });
  expect(owner()).toBeUndefined();
  clock += 1000;
  start();
  append({ type: "turn_context", payload: { sandbox_policy: { type: "workspace-write" } } });
  append({ type: "response_item", payload: { type: "custom_tool_call", name: "apply_patch", input: "*** Update File: a.ts" } });
  expect(owner()).toBe(id.codex);
  append({ type: "event_msg", payload: { type: "turn_aborted" } });
  expect(owner()).toBeUndefined();
});

test("写入后只读活动不能给仓库续锁，期间不能因大段输出漏掉写入", () => {
  const { item, cmd } = session();
  cmd("git status && git add -- src/a.ts");
  expect(owner()).toBe(id.codex);
  clock += 1000;
  item({ type: "CommandExecution", command: ["cat", "README.md"], aggregated_output: "x".repeat(320_000) });
  expect(owner()).toBe(id.codex);
  clock += 16 * 60_000;
  cmd("git status");
  expect(owner()).toBeUndefined();
  cmd("printf hello > README.md");
  expect(owner()).toBe(id.codex);
});

test("Codex 只改其他目录不占当前项目，新一轮 shell 脚本实际写入才占", () => {
  const { item, cmd } = session();
  item({ type: "FileChange", changes: { [join(home, "project-other/a.ts")]: { type: "update" } } });
  expect(owner()).toBeUndefined();
  cmd('python3 -c \'from pathlib import Path; Path("a.ts").write_text("edit")\'');
  expect(owner()).toBe(id.codex);
});

test("Codex 执行器里嵌套的写入要在命令回执之前挡住看板", () => {
  const { append } = session();
  append({ type: "response_item", payload: { type: "custom_tool_call", name: "exec", input: 'await tools.exec_command({cmd:"git add -- app.ts"})' } });
  expect(owner()).toBe(id.codex);
});

for (const agent of ["claude", "antigravity"] as const) test(agent + " 读文件时让出仓库，编辑时占用", () => {
  const { append } = session(agent);
  const call = (name: string) => append(agent === "claude"
    ? { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", name, input: { file_path: join(repo, "a.ts") } }] } }
    : { type: "PLANNER_RESPONSE", source: "MODEL", tool_calls: [{ name, args: { TargetFile: join(repo, "a.ts") } }] });
  call(agent === "claude" ? "Read" : "view_file");
  expect(owner()).toBeUndefined();
  call(agent === "claude" ? "Edit" : "replace_file_content");
  expect(owner()).toBe(id[agent]);
});
