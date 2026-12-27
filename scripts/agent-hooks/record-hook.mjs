#!/usr/bin/env node
// 新玄武用的 hook：主人自己的 Codex、Claude 开工、停下时，在本机记一笔时间和目录。
// 不联网，不读配置，不留说过的话。玄武要看内容，由这台上的节点去读它们自己存的对话。
//   node session-hook.mjs claude|codex|pi-coding-agent|antigravity     事件从标准输入来
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

const DIR = process.env.XUANWU_AGENT_HOOK_DIR || join(homedir(), ".xuanwu", "agent-hooks");
const EVENTS = { UserPromptSubmit: "prompt_at", PreInvocation: "prompt_at", Stop: "stop_at", SessionEnd: "end_at" };
const agent = process.argv[2];
const OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
// 只认一条明确提交命令。管道、替换、改分支、合并都留给主人确认。
const COMMIT = /^git\s+commit\s+(?:-m|--message)\s+("[^"\r\n$`\\|&;<>]+"|'[^'\r\n$`\\|&;<>]+')$/;
const env = { PATH: process.env.PATH, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "", GIT_TERMINAL_PROMPT: "0" };
const git = (cwd, ...args) => execFileSync("git", ["--no-optional-locks", "--no-replace-objects", "--no-lazy-fetch", ...args],
  { cwd, env, stdio: ["ignore", "pipe", "ignore"], encoding: "utf8", timeout: 700, maxBuffer: 8192 }).trimEnd();

function snapshot(cwd) {
  const root = git(cwd, "rev-parse", "--show-toplevel"), metadata = join(root, ".git");
  if (!lstatSync(metadata).isDirectory() || realpathSync(metadata) !== metadata ||
    git(root, "rev-parse", "--absolute-git-dir") !== metadata ||
    git(root, "rev-parse", "--path-format=absolute", "--git-common-dir") !== metadata) return null;
  const branch = git(root, "symbolic-ref", "-q", "HEAD"), head = git(root, "rev-parse", "--verify", "HEAD");
  return /^refs\/heads\/.+/.test(branch) && OID.test(head) ? { cwd, root, branch, head } : null;
}

function successfulOutput(response) {
  if (typeof response?.stdout === "string" && (response.exit_code === 0 || response.exitCode === 0)) return response.stdout;
  if (typeof response === "string" && /^Process exited with code 0\r?$/m.test(response)) return response;
  return "";
}

function recordCommit(event, id, input) {
  if (!["claude", "codex"].includes(agent) || input.tool_name !== "Bash" || typeof input.tool_use_id !== "string" ||
    !/^[\w-]{1,200}$/.test(input.tool_use_id) || typeof input.cwd !== "string" || !isAbsolute(input.cwd)) return;
  const key = createHash("sha256").update(JSON.stringify([agent, id, input.turn_id, input.tool_use_id])).digest("hex");
  const pending = join(DIR, `commit-pending-${key}.json`);
  const command = typeof input.tool_input?.command === "string" ? input.tool_input.command.trim() : "";
  if (command.length > 2048 || !COMMIT.test(command) || input.tool_input?.workdir && input.tool_input.workdir !== input.cwd) {
    if (event === "PostToolUse") rmSync(pending, { force: true });
    return;
  }
  const cwd = realpathSync(input.cwd);
  if (event === "PreToolUse") {
    const before = snapshot(cwd);
    if (!before) return;
    mkdirSync(DIR, { recursive: true, mode: 0o700 });
    writeFileSync(pending, JSON.stringify({ ...before, at: Date.now() }), { mode: 0o600, flag: "wx" });
    return;
  }
  let before;
  try {
    if (!lstatSync(pending).isFile()) return;
    before = JSON.parse(readFileSync(pending, "utf8"));
  } finally { rmSync(pending, { force: true }); }
  if (before.cwd !== cwd || Date.now() - before.at > 120_000) return;
  const output = successfulOutput(input.tool_response);
  if (!output) return;
  const after = snapshot(cwd);
  if (!after || before.root !== after.root || before.branch !== after.branch || before.head === after.head) return;
  const parents = git(after.root, "rev-list", "--parents", "--max-count=1", after.head);
  if (parents !== `${after.head} ${before.head}`) return;
  const [latest, previous] = git(after.root, "reflog", "-2", "--format=%H%x00%gs", after.branch).split("\n");
  if (!latest.startsWith(`${after.head}\0commit:`) || !previous?.startsWith(`${before.head}\0`)) return;
  const prefix = output.split(/\r?\n/).map(line => /^\[([^ ]+) ([a-f0-9]{7,64})\] /.exec(line))
    .find(match => match?.[1] === after.branch.slice("refs/heads/".length) && after.head.startsWith(match[2]))?.[2];
  if (!prefix || git(after.root, "rev-parse", `--disambiguate=${prefix}`) !== after.head) return;
  writeFileSync(join(DIR, `commit-${agent}-${id}-${after.head}.json`),
    JSON.stringify({ v: 1, agent, sessionId: id, cwd, root: after.root, branch: after.branch, before: before.head, oid: after.head, at: Date.now() }),
    { mode: 0o600, flag: "wx" });
}

function record() {
  if (process.env.XUANWU_MANAGED_EXECUTION === "1") return; // 玄武派出去的，它自己知道
  if (!["claude", "codex", "pi-coding-agent", "antigravity"].includes(agent)) return;
  const input = JSON.parse(readFileSync(0, "utf8"));
  const kind = input.hook_event_name ?? input.hookEventName, event = EVENTS[kind], id = String(input.session_id ?? input.thread_id ?? input.conversationId ?? "");
  if (!/^[A-Za-z0-9._:-]{1,200}$/.test(id)) return;
  if (kind === "PreToolUse" || kind === "PostToolUse") return recordCommit(kind, id, input);
  if (!event) return;
  if (event === "stop_at" && input.continuationActive === true) return;
  const file = join(DIR, `state-${agent}-${id}.json`);
  let old = {};
  try { old = JSON.parse(readFileSync(file, "utf8")); } catch { /* 头一回 */ }
  // Antigravity 一轮里会来好几次，只算第一次。
  if (agent === "antigravity" && event === "prompt_at" && old.prompt_at > (old.stop_at ?? "")) return;
  const { end_at: _over, ...rest } = old;
  const next = { ...(event === "prompt_at" ? rest : old), session_id: id, cwd: String(input.cwd ?? process.cwd()).slice(0, 1000), [event]: new Date().toISOString() };
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(next), { mode: 0o600 });
  renameSync(`${file}.${process.pid}.tmp`, file);
}
try { record(); } catch { /* 记不成也不打扰 agent */ }
if (agent === "antigravity") process.stdout.write("{}\n");
