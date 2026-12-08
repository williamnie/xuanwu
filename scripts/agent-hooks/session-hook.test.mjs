// node --test scripts/agent-hooks/session-hook.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const HOOK = join(here, "session-hook.mjs");
const INSTALL = join(here, "install.mjs");

async function fakeHub(status = 200) {
  const received = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => { received.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(body) }); res.writeHead(status).end("{}"); });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, received, close: () => server.close() };
}
function hookDir(hub) {
  const dir = mkdtempSync(join(tmpdir(), "xw-hook-"));
  writeFileSync(join(dir, "config.json"), JSON.stringify({ hub, token: "xw_device_test" }));
  return dir;
}
const run = (dir, agent, payload, env = {}) => spawnSync(process.execPath, [HOOK, agent], {
  input: JSON.stringify(payload), env: { ...process.env, XUANWU_AGENT_HOOK_DIR: dir, XUANWU_MANAGED_EXECUTION: "", ...env }, encoding: "utf8"
});
async function until(check, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return; await new Promise(r => setTimeout(r, 50)); }
  throw new Error("timed out");
}

test("prompt and stop are reported in the background without any stdout", async () => {
  const hub = await fakeHub();
  const dir = hookDir(hub.url);
  const a = run(dir, "claude", { hook_event_name: "UserPromptSubmit", session_id: "s1", cwd: here, prompt: "修一下" });
  assert.equal(a.status, 0); assert.equal(a.stdout, "");
  await until(() => hub.received.length === 1);
  const b = run(dir, "claude", { hook_event_name: "Stop", session_id: "s1", cwd: here, last_assistant_message: "好了" });
  assert.equal(b.stdout, "");
  await until(() => hub.received.length === 2);
  hub.close();
  assert.equal(hub.received[0].path, "/api/agent-sessions/report");
  assert.equal(hub.received[0].auth, "Bearer xw_device_test");
  assert.deepEqual(hub.received.map(r => [r.body[0].event, r.body[0].text, r.body[0].agent]), [["prompt", "修一下", "claude"], ["stop", "好了", "claude"]]);
  assert.ok(hub.received[0].body[0].branch.length > 0, "git branch from cwd");
});

test("stop without last_assistant_message falls back to the transcript tail", async () => {
  const hub = await fakeHub();
  const dir = hookDir(hub.url);
  const transcript = join(dir, "t.jsonl");
  writeFileSync(transcript, [
    { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "旧的" }] } },
    { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "最新回复" }] } }
  ].map(r => JSON.stringify(r)).join("\n"));
  run(dir, "codex", { hook_event_name: "Stop", session_id: "t1", transcript_path: transcript });
  await until(() => hub.received.length === 1);
  hub.close();
  assert.equal(hub.received[0].body[0].text, "最新回复");
});

test("hub unreachable: reports wait in the spool and go out in order next time", async () => {
  const dead = await fakeHub(); dead.close();
  const dir = hookDir(dead.url);
  run(dir, "codex", { hook_event_name: "UserPromptSubmit", session_id: "s2", prompt: "一" });
  run(dir, "codex", { hook_event_name: "Stop", session_id: "s2", last_assistant_message: "二" });
  await until(() => existsSync(join(dir, "spool.jsonl")) && readFileSync(join(dir, "spool.jsonl"), "utf8").trim().split("\n").length === 2);
  const hub = await fakeHub();
  writeFileSync(join(dir, "config.json"), JSON.stringify({ hub: hub.url, token: "xw_device_test" }));
  run(dir, "codex", { hook_event_name: "UserPromptSubmit", session_id: "s2", prompt: "三" });
  await until(() => hub.received.flatMap(r => r.body).length === 3);
  hub.close();
  assert.deepEqual(hub.received.flatMap(r => r.body).map(r => r.text), ["一", "二", "三"]);
});

test("玄武's own runs and unconfigured machines report nothing", async () => {
  const hub = await fakeHub();
  const dir = hookDir(hub.url);
  run(dir, "claude", { hook_event_name: "Stop", session_id: "s3", last_assistant_message: "x" }, { XUANWU_MANAGED_EXECUTION: "1" });
  const empty = mkdtempSync(join(tmpdir(), "xw-hook-none-"));
  assert.equal(run(empty, "claude", { hook_event_name: "Stop", session_id: "s3" }).status, 0);
  assert.equal(run(dir, "claude", "not json").status, 0);
  await new Promise(r => setTimeout(r, 400));
  hub.close();
  assert.equal(hub.received.length, 0);
  assert.equal(existsSync(join(dir, "spool.jsonl")), false);
});

test("installer appends next to existing hooks and uninstall removes only ours", () => {
  const home = mkdtempSync(join(tmpdir(), "xw-home-"));
  mkdirSync(join(home, ".claude")); mkdirSync(join(home, ".codex"));
  const orca = { hooks: [{ type: "command", command: "orca-hook.sh" }] };
  writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ theme: "dark", hooks: { Stop: [orca] } }));
  writeFileSync(join(home, ".codex", "hooks.json"), JSON.stringify({ hooks: { Stop: [orca] } }));
  const env = { ...process.env, XUANWU_INSTALL_HOME: home };
  for (let i = 0; i < 2; i++) {
    const r = spawnSync(process.execPath, [INSTALL, "--hub", "http://127.0.0.1:9", "--token", "xw_device_t"], { env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  }
  const claude = JSON.parse(readFileSync(join(home, ".claude", "settings.json"), "utf8"));
  assert.equal(claude.theme, "dark");
  assert.equal(claude.hooks.Stop.length, 2, "re-install does not duplicate");
  assert.deepEqual(claude.hooks.Stop[0], orca);
  assert.deepEqual(Object.keys(claude.hooks).sort(), ["SessionEnd", "Stop", "UserPromptSubmit"]);
  const codex = JSON.parse(readFileSync(join(home, ".codex", "hooks.json"), "utf8"));
  assert.deepEqual(Object.keys(codex.hooks).sort(), ["Stop", "UserPromptSubmit"]);
  assert.match(codex.hooks.Stop[1].hooks[0].command, / codex # xuanwu-session-hook$/);
  const config = join(home, ".xuanwu", "agent-hooks", "config.json");
  assert.equal(JSON.parse(readFileSync(config, "utf8")).hub, "http://127.0.0.1:9");
  assert.equal(statSync(config).mode & 0o777, 0o600);
  assert.equal(spawnSync(process.execPath, [INSTALL, "--uninstall"], { env }).status, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(home, ".claude", "settings.json"), "utf8")).hooks, { Stop: [orca] });
  assert.deepEqual(JSON.parse(readFileSync(join(home, ".codex", "hooks.json"), "utf8")).hooks, { Stop: [orca] });
  assert.equal(existsSync(join(home, ".xuanwu", "agent-hooks")), false);
});

test("换中心不能带走尚未上报的会话；重新安装保留同组的第三方 hook", () => {
  const home = mkdtempSync(join(tmpdir(), "xw-hook-switch-"));
  const cli = (hub, token) => spawnSync(process.execPath, [INSTALL, "--hub", hub, "--token", token], {
    env: { ...process.env, XUANWU_INSTALL_HOME: home }, encoding: "utf8"
  });
  const old = "http://127.0.0.1:9001", next = "http://127.0.0.1:9002";
  assert.equal(cli(old, "first").status, 0);
  const path = join(home, ".claude/settings.json");
  const config = JSON.parse(readFileSync(path, "utf8"));
  const thirdParty = { type: "command", command: "other-hook" };
  config.hooks.Stop[0].hooks.push(thirdParty);
  writeFileSync(path, JSON.stringify(config));
  const dir = join(home, ".xuanwu/agent-hooks");
  writeFileSync(join(dir, "spool.jsonl"), "{}\n");
  assert.notEqual(cli(next, "second").status, 0);
  assert.equal(JSON.parse(readFileSync(join(dir, "config.json"), "utf8")).hub, old);
  assert.equal(cli(old, "first").status, 0);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).hooks.Stop[0].hooks, [thirdParty]);
});

test("reports the matching desktop session name, including renames", async t => {
  const hub = await fakeHub();
  t.after(hub.close);
  const dir = hookDir(hub.url);
  const transcript = join(dir, "claude.jsonl");
  writeFileSync(transcript, [
    { type: "custom-title", customTitle: "旧名称", sessionId: "c1" },
    { type: "custom-title", customTitle: "新版会话导航", sessionId: "c1" },
    { type: "ai-title", aiTitle: "自动标题", sessionId: "c1" },
    { type: "custom-title", customTitle: "另一个会话", sessionId: "c2" },
  ].map(row => JSON.stringify(row)).join("\n"));
  run(dir, "claude", { hook_event_name: "Stop", session_id: "c1", transcript_path: transcript, last_assistant_message: "已完成" });
  await until(() => hub.received.length === 1);
  writeFileSync(join(dir, "session_index.jsonl"), [
    { id: "s1", thread_name: "旧名称" }, { id: "s1", thread_name: "项目动态" },
    { id: "s10", thread_name: "另一个会话" }
  ].map(row => JSON.stringify(row)).join("\n"));
  run(dir, "codex", { hook_event_name: "Stop", session_id: "s1", last_assistant_message: "已完成" }, { CODEX_HOME: dir });
  await until(() => hub.received.length === 2);
  assert.deepEqual(hub.received.map(r => r.body[0].session_title), ["新版会话导航", "项目动态"]);
});

test("a hub rejecting title metadata still receives the original report", async t => {
  const hub = await fakeHub(400);
  t.after(hub.close);
  run(hookDir(hub.url), "claude", { hook_event_name: "Stop", session_id: "old", session_title: "我的会话", last_assistant_message: "已完成" });
  await until(() => hub.received.length === 2);
  const { session_title, ...legacy } = hub.received[0].body[0];
  assert.equal(session_title, "我的会话");
  assert.deepEqual(hub.received[1].body, [legacy]);
});

test("antigravity hooks report prompt once per turn, parse PLANNER_RESPONSE, and emit valid JSON stdout", async t => {
  const hub = await fakeHub();
  t.after(hub.close);
  const dir = hookDir(hub.url);
  const transcript = join(dir, "agy-transcript.jsonl");
  writeFileSync(transcript, [
    { type: "USER_INPUT", content: "排查问题" },
    { type: "PLANNER_RESPONSE", content: "已定位并修复。" }
  ].map(r => JSON.stringify(r)).join("\n"));
  const p1 = run(dir, "antigravity", { hookEventName: "PreInvocation", conversationId: "conv-1", cwd: here, lastUserInput: "排查问题", transcriptPath: transcript });
  assert.equal(p1.status, 0);
  assert.equal(p1.stdout.trim(), "{}");
  await until(() => hub.received.length === 1);
  // 同一轮工具调用再次触发 PreInvocation 不重复上报 prompt。
  const p2 = run(dir, "antigravity", { hookEventName: "PreInvocation", conversationId: "conv-1", cwd: here, lastUserInput: "排查问题", transcriptPath: transcript });
  assert.equal(p2.stdout.trim(), "{}");
  // continuationActive=true 的 Stop 不算真正结束。
  run(dir, "antigravity", { hookEventName: "Stop", conversationId: "conv-1", cwd: here, transcriptPath: transcript, continuationActive: true });
  // 真正 Stop。
  const stop = run(dir, "antigravity", { hookEventName: "Stop", conversationId: "conv-1", cwd: here, transcriptPath: transcript, continuationActive: false });
  assert.equal(stop.stdout.trim(), "{}");
  await until(() => hub.received.length === 2);
  assert.deepEqual(hub.received.map(r => [r.body[0].agent, r.body[0].event, r.body[0].text]), [
    ["antigravity", "prompt", "排查问题"],
    ["antigravity", "stop", "已定位并修复。"]
  ]);
});

test("installer configures and uninstalls antigravity hooks.json and standalone pi extension without touching user files", () => {
  const home = mkdtempSync(join(tmpdir(), "xw-home-all-"));
  mkdirSync(join(home, ".claude"), { recursive: true });
  mkdirSync(join(home, ".gemini", "config"), { recursive: true });
  mkdirSync(join(home, ".pi", "agent", "extensions"), { recursive: true });
  writeFileSync(join(home, ".gemini", "config", "hooks.json"), JSON.stringify({ other: { Stop: [{ type: "command", command: "echo hi" }] } }));
  writeFileSync(join(home, ".pi", "agent", "extensions", "ocs.ts"), "// user ext\n");
  const env = { ...process.env, XUANWU_INSTALL_HOME: home };
  const r = spawnSync(process.execPath, [INSTALL, "--hub", "http://127.0.0.1:9", "--token", "xw_device_t"], { env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const agyHooks = JSON.parse(readFileSync(join(home, ".gemini", "config", "hooks.json"), "utf8"));
  assert.ok(agyHooks.other, "preserves existing AGY hooks");
  assert.deepEqual(Object.keys(agyHooks["xuanwu-session-hook"]).sort(), ["PreInvocation", "Stop"]);
  const piExtPath = join(home, ".pi", "agent", "extensions", "xuanwu-session-hook.ts");
  assert.equal(existsSync(piExtPath), true);
  assert.match(readFileSync(piExtPath, "utf8"), /pi-coding-agent/);
  assert.equal(spawnSync(process.execPath, [INSTALL, "--uninstall"], { env }).status, 0);
  const afterAgy = JSON.parse(readFileSync(join(home, ".gemini", "config", "hooks.json"), "utf8"));
  assert.equal(afterAgy["xuanwu-session-hook"], undefined);
  assert.ok(afterAgy.other);
  assert.equal(existsSync(piExtPath), false);
  assert.equal(existsSync(join(home, ".pi", "agent", "extensions", "ocs.ts")), true);
});
