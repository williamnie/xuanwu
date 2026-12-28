// node --test scripts/agent-hooks/record-hook.test.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("record-hook.mjs", import.meta.url)), INSTALL = fileURLToPath(new URL("install.mjs", import.meta.url));
const fresh = () => mkdtempSync(join(tmpdir(), "xw-record-"));
const run = (dir, agent, payload, env = {}) => spawnSync(process.execPath, [HOOK, agent], { input: typeof payload === "string" ? payload : JSON.stringify(payload), env: { ...process.env, XUANWU_AGENT_HOOK_DIR: dir, XUANWU_MANAGED_EXECUTION: "", ...env }, encoding: "utf8" });
const state = (dir, agent, id) => JSON.parse(readFileSync(join(dir, `state-${agent}-${id}.json`), "utf8"));

test("没有老玄武的配置也照样记：开工、停下、关掉各记一笔，不留你说的话，也不攒着等发", () => {
  const dir = join(fresh(), "还没有的目录");
  assert.equal(run(dir, "claude", { hook_event_name: "UserPromptSubmit", session_id: "s1", cwd: "/项目", prompt: "密码是 abc" }).stdout, "");
  assert.deepEqual(Object.keys(state(dir, "claude", "s1")), ["session_id", "cwd", "prompt_at"]);
  run(dir, "claude", { hook_event_name: "Stop", session_id: "s1", cwd: "/项目", last_assistant_message: "好了" });
  run(dir, "claude", { hook_event_name: "SessionEnd", session_id: "s1", cwd: "/项目" });
  const got = state(dir, "claude", "s1");
  assert.equal(got.cwd, "/项目");
  assert.ok(got.prompt_at <= got.stop_at && got.stop_at <= got.end_at);
  assert.deepEqual(readdirSync(dir), ["state-claude-s1.json"]);
  assert.equal(statSync(join(dir, "state-claude-s1.json")).mode & 0o777, 0o600);
  // 接着开，就不算关掉了。
  run(dir, "claude", { hook_event_name: "UserPromptSubmit", session_id: "s1", cwd: "/项目" });
  assert.equal(state(dir, "claude", "s1").end_at, undefined);
});

test("玄武自己派的不记；编号不对、内容不对的不记；写不进去也不吵 agent", () => {
  const dir = fresh();
  run(dir, "codex", { hook_event_name: "Stop", session_id: "s1", cwd: "/" }, { XUANWU_MANAGED_EXECUTION: "1" });
  run(dir, "codex", { hook_event_name: "Stop", session_id: "../../x", cwd: "/" });
  run(dir, "别的", { hook_event_name: "Stop", session_id: "s1", cwd: "/" });
  assert.equal(run(dir, "codex", "不是 JSON").status, 0);
  assert.deepEqual(readdirSync(dir), []);
  chmodSync(dir, 0o500);
  const got = run(dir, "codex", { hook_event_name: "Stop", session_id: "s1", cwd: "/" });
  assert.deepEqual([got.status, got.stdout, got.stderr], [0, "", ""]);
});

test("会话中确实跑过提交才记完整版本，失败和同名人后来改的版本不算", t => {
  const dir = realpathSync(fresh()), cwd = join(dir, "repo");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(cwd);
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git("init", "-qb", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  writeFileSync(join(cwd, "guide.md"), "A");
  git("add", "--", "guide.md");
  git("commit", "-qm", "A");
  const base = git("rev-parse", "HEAD");
  const native = (kind, id, extra = {}) => run(dir, "codex", { session_id: "s1", turn_id: "t1", cwd, tool_name: "Bash",
    hook_event_name: kind, tool_use_id: id, tool_input: { command: "git commit -m 'next'" }, ...extra });
  native("PreToolUse", "committed");
  writeFileSync(join(cwd, "guide.md"), "B");
  git("add", "--", "guide.md");
  const output = git("commit", "-m", "next"), oid = git("rev-parse", "HEAD");
  native("PostToolUse", "committed", { tool_response: { exit_code: 0, stdout: output } });
  const proof = readdirSync(dir).find(one => /^commit-codex-s1-/.test(one));
  assert.ok(proof);
  const { at, ...binding } = JSON.parse(readFileSync(join(dir, proof), "utf8"));
  assert.equal(typeof at, "number");
  assert.deepEqual(binding, { v: 1, agent: "codex", sessionId: "s1", cwd, root: cwd, branch: "refs/heads/main", before: base, oid });

  native("PreToolUse", "another");
  writeFileSync(join(cwd, "guide.md"), "C");
  git("add", "--", "guide.md");
  git("commit", "-qm", "next");
  native("PostToolUse", "another", { tool_response: { exit_code: 1, stdout: output } });
  native("PostToolUse", "untagged", { tool_response: { exit_code: 0, stdout: output } });
  assert.equal(readdirSync(dir).filter(one => /^commit-codex-s1-/.test(one)).length, 1);
});

test("Antigravity 要一个空对象的回话；一轮里重复来的只算第一次", () => {
  const dir = fresh();
  const ask = more => run(dir, "antigravity", { conversationId: "c1", cwd: "/", ...more });
  assert.equal(ask({ hookEventName: "PreInvocation" }).stdout, "{}\n");
  const first = state(dir, "antigravity", "c1").prompt_at;
  ask({ hookEventName: "PreInvocation" });
  ask({ hookEventName: "Stop", continuationActive: true });
  assert.deepEqual([state(dir, "antigravity", "c1").prompt_at, state(dir, "antigravity", "c1").stop_at], [first, undefined]);
  assert.equal(run(dir, "antigravity", {}, { XUANWU_MANAGED_EXECUTION: "1" }).stdout, "{}\n");
});

test("Antigravity：它自己开的子会话不记；上一轮没等到停下就关了，新的一轮照样记", () => {
  const dir = fresh();
  const ask = more => run(dir, "antigravity", { hookEventName: "PreInvocation", conversationId: "c1", rootConversationId: "c1", cwd: "/", ...more });
  ask({ conversationId: "c2" });
  assert.deepEqual(readdirSync(dir), []);
  ask({ invocationNum: 0 });
  const first = state(dir, "antigravity", "c1").prompt_at;
  ask({ invocationNum: 3 });
  assert.equal(state(dir, "antigravity", "c1").prompt_at, first);
  ask({ invocationNum: 0 });
  assert.ok(state(dir, "antigravity", "c1").prompt_at > first);
});

test("装：Antigravity 的也登记上，别人登记的不动；再装一遍一字不改", () => {
  const home = fresh(), file = join(home, ".gemini/config/hooks.json");
  mkdirSync(join(home, ".gemini/config"), { recursive: true });
  const others = { herdr: { PreInvocation: [{ type: "command", command: "别人的", timeout: 10 }] } };
  writeFileSync(file, JSON.stringify(others));
  const install = () => spawnSync(process.execPath, [INSTALL, "--local"], { env: { ...process.env, XUANWU_INSTALL_HOME: home }, encoding: "utf8" });
  assert.match(install().stdout, /antigravity/);
  const { "xuanwu-session-hook": mine, ...rest } = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(rest, others);
  assert.deepEqual(Object.keys(mine).sort(), ["PreInvocation", "Stop"]);
  for (const [one] of Object.values(mine)) assert.match(one.command, /session-hook\.mjs' antigravity # xuanwu-session-hook$/);
  const before = readFileSync(file, "utf8");
  assert.doesNotMatch(install().stdout, /antigravity/);
  assert.equal(readFileSync(file, "utf8"), before);
  // 没装 agy 的电脑，不替它建目录。
  const bare = fresh();
  spawnSync(process.execPath, [INSTALL, "--local"], { env: { ...process.env, XUANWU_INSTALL_HOME: bare } });
  assert.equal(existsSync(join(bare, ".gemini")), false);
});

test("本人会话新建文件的原生写入回执只留下路径和内容指纹", t => {
  const dir = realpathSync(fresh()), cwd = join(dir, "repo"), file = join(cwd, "notes.md");
  mkdirSync(cwd);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => {
    const got = spawnSync("git", args, { cwd, encoding: "utf8" });
    assert.equal(got.status, 0, got.stderr);
  };
  git("init", "-qb", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("commit", "--allow-empty", "-qm", "A");
  const content = "本人写的初版";
  const native = hook_event_name => run(dir, "claude", { session_id: "s1", cwd, hook_event_name, tool_name: "Write", tool_use_id: "tool1",
    tool_input: { file_path: file, content }, ...(hook_event_name === "PostToolUse" ? { tool_response: { type: "create", filePath: file } } : {}) });
  native("PreToolUse");
  writeFileSync(file, content);
  native("PostToolUse");
  const proof = readdirSync(dir).find(one => one.startsWith("newfile-claude-s1-"));
  assert.ok(proof);
  const text = readFileSync(join(dir, proof), "utf8"), parsed = JSON.parse(text);
  assert.ok(!text.includes(content));
  assert.equal(parsed.path, "notes.md");
  assert.equal(parsed.digest, createHash("sha256").update(content).digest("hex"));
});

test("原生覆盖干净的已跟踪文件可以取证，写前已有未知改动的同类文件不能", t => {
  const dir = realpathSync(fresh()), cwd = join(dir, "repo"), clean = "clean.md", mixed = "mixed.md";
  mkdirSync(cwd);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => {
    const got = spawnSync("git", args, { cwd, encoding: "utf8" });
    assert.equal(got.status, 0, got.stderr);
    return got.stdout.trim();
  };
  git("init", "-qb", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  for (const path of [clean, mixed]) writeFileSync(join(cwd, path), "原版\n");
  git("add", "--", clean, mixed);
  git("commit", "-qm", "A");
  writeFileSync(join(cwd, mixed), "写前已经有别的改动\n");
  for (const path of [clean, mixed]) {
    const file = join(cwd, path), content = "本人会话覆盖后的内容\n";
    const native = (hook_event_name, tool_response) => run(dir, "claude", { session_id: "s1", cwd, hook_event_name, tool_name: "Write",
      tool_use_id: path.replace(".md", ""), tool_input: { file_path: file, content }, tool_response });
    native("PreToolUse");
    writeFileSync(file, content);
    native("PostToolUse", { type: "update", filePath: file });
  }
  const files = readdirSync(dir).filter(one => one.startsWith("newfile-claude-s1-"));
  assert.equal(files.length, 1);
  const proof = JSON.parse(readFileSync(join(dir, files[0]), "utf8"));
  assert.equal(proof.path, clean);
  assert.equal(proof.base, git("rev-parse", `HEAD:${clean}`));
});

test("装：原来登记过的命令一字不动，只换脚本；没登记的补上，别人的 hook 不碰", () => {
  const home = fresh(), at = path => join(home, path), read = path => JSON.parse(readFileSync(at(path), "utf8"));
  for (const dir of [".claude", ".codex", ".xuanwu/agent-hooks"]) mkdirSync(at(dir), { recursive: true });
  const node = at("老的node"); writeFileSync(node, "");
  const old = `'${node}' '${at(".xuanwu/agent-hooks/session-hook.mjs")}' codex # xuanwu-session-hook`, hook = command => ({ hooks: [{ type: "command", command, timeout: 5 }] });
  const codex = { hooks: { UserPromptSubmit: [hook("别人的"), hook(old)], Stop: [hook(old)] } };
  writeFileSync(at(".codex/hooks.json"), JSON.stringify(codex));
  writeFileSync(at(".claude/settings.json"), JSON.stringify({ model: "x", hooks: { Stop: [hook("别人的")] } }));
  writeFileSync(at(".xuanwu/agent-hooks/session-hook.mjs"), "老的"); writeFileSync(at(".xuanwu/agent-hooks/config.json"), "{}");
  const install = () => spawnSync(process.execPath, [INSTALL, "--local"], { env: { ...process.env, XUANWU_INSTALL_HOME: home }, encoding: "utf8" });
  assert.equal(install().status, 0);
  assert.deepEqual(read(".codex/hooks.json"), codex);
  assert.equal(readFileSync(at(".xuanwu/agent-hooks/session-hook.mjs"), "utf8"), readFileSync(HOOK, "utf8"));
  const claude = read(".claude/settings.json");
  assert.equal(claude.model, "x");
  assert.equal(claude.hooks.Stop[0].hooks[0].command, "别人的");
  for (const event of ["UserPromptSubmit", "Stop", "SessionEnd"]) assert.match(claude.hooks[event].at(-1).hooks[0].command, /session-hook\.mjs' claude # xuanwu-session-hook$/);
  assert.equal(existsSync(at(".xuanwu/agent-hooks/config.json")), true); // 老凭据留给人确认过再删
  const before = readFileSync(at(".claude/settings.json"), "utf8");
  install();
  assert.equal(readFileSync(at(".claude/settings.json"), "utf8"), before);
  const optIn = spawnSync(process.execPath, [INSTALL, "--local", "--commit-evidence"], { env: { ...process.env, XUANWU_INSTALL_HOME: home } });
  assert.equal(optIn.status, 0);
  const added = read(".codex/hooks.json").hooks;
  assert.deepEqual(added.UserPromptSubmit, codex.hooks.UserPromptSubmit);
  assert.equal(added.PostToolUse[0].matcher, "Bash");
  install();
  assert.deepEqual(read(".codex/hooks.json").hooks, added);
});
