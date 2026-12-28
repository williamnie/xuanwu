#!/usr/bin/env node
// 新玄武用的 hook：主人自己的 Codex、Claude、agy 开工、停下时，在本机记一笔时间和目录。
// 不联网，不读配置，不留说过的话。玄武要看内容，由这台上的节点去读它们自己存的对话。
//   node session-hook.mjs claude|codex|pi-coding-agent|antigravity     事件从标准输入来
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative } from "node:path";

const DIR = process.env.XUANWU_AGENT_HOOK_DIR || join(homedir(), ".xuanwu", "agent-hooks");
const EVENTS = { UserPromptSubmit: "prompt_at", PreInvocation: "prompt_at", Stop: "stop_at", SessionEnd: "end_at" };
const agent = process.argv[2];
const OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
// 只认一条明确提交命令。管道、替换、改分支、合并都留给主人确认。
const COMMIT = /^git\s+commit\s+(?:-m|--message)\s+("[^"\r\n$`\\|&;<>]+"|'[^'\r\n$`\\|&;<>]+')$/;
const env = { PATH: process.env.PATH, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "", GIT_TERMINAL_PROMPT: "0" };
const git = (cwd, ...args) => execFileSync("git", ["--no-optional-locks", "--no-replace-objects", "--literal-pathspecs", "-c", "protocol.allow=never", ...args],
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

function recordFileWrite(event, id, input) {
  if (agent !== "claude" || input.tool_name !== "Write" || typeof input.tool_use_id !== "string" ||
    !/^[\w-]{1,200}$/.test(input.tool_use_id) || typeof input.cwd !== "string" || !isAbsolute(input.cwd)) return;
  const requested = input.tool_input?.file_path, content = input.tool_input?.content;
  if (typeof requested !== "string" || !isAbsolute(requested) || typeof content !== "string" || Buffer.byteLength(content) > 262_144) return;
  const cwd = realpathSync(input.cwd), repo = snapshot(cwd);
  if (!repo) return;
  const real = join(realpathSync(dirname(requested)), basename(requested)), path = relative(repo.root, real);
  if (!path || isAbsolute(path) || /[\u0000-\u001f\u007f]/.test(path) || path.split("/").some(part => part.startsWith("."))) return;
  const hash = value => createHash("sha256").update(value).digest("hex");
  const pending = join(DIR, `newfile-pending-${hash(JSON.stringify([id, input.tool_use_id]))}.json`);
  const proof = { v: 1, agent, sessionId: id, cwd, root: repo.root, head: repo.head, path, digest: hash(content) };
  if (event === "PreToolUse") {
    const stat = lstatSync(real, { throwIfNoEntry: false });
    const indexed = git(repo.root, "ls-files", "--stage", "-z", "--", path);
    let base;
    if (stat) {
      if (!stat.isFile() || stat.size > 262_144) return;
      const mode = stat.mode & 0o111 ? "100755" : "100644";
      const entry = /^(?:100644|100755) ([a-f0-9]{40}|[a-f0-9]{64}) 0\t/.exec(indexed);
      if (!entry || indexed !== `${mode} ${entry[1]} 0\t${path}\0` ||
        git(repo.root, "ls-tree", "-z", repo.head, "--", path) !== `${mode} blob ${entry[1]}\t${path}\0` ||
        git(repo.root, "hash-object", "--no-filters", "--", path) !== entry[1]) return;
      base = entry[1];
    } else if (indexed) return;
    mkdirSync(DIR, { recursive: true, mode: 0o700 });
    writeFileSync(pending, JSON.stringify({ ...proof, ...(base ? { base } : {}), at: Date.now() }), { mode: 0o600, flag: "wx" });
    return;
  }
  let previous;
  try {
    if (!lstatSync(pending).isFile()) return;
    previous = JSON.parse(readFileSync(pending, "utf8"));
  } finally { rmSync(pending, { force: true }); }
  const { at, base, ...before } = previous, response = input.tool_response;
  if (Date.now() - at > 120_000 || JSON.stringify(before) !== JSON.stringify(proof)
    || response?.type !== (base ? "update" : "create") || response.filePath !== requested) return;
  const stat = lstatSync(real, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > 262_144 || hash(readFileSync(real)) !== proof.digest) return;
  const mode = stat.mode & 0o111 ? "100755" : "100644";
  if (git(repo.root, "ls-files", "--stage", "-z", "--", path) !== (base ? `${mode} ${base} 0\t${path}\0` : "")) return;
  const output = join(DIR, `newfile-${agent}-${id}-${hash([repo.root, path].join("\0"))}.json`);
  const temporary = `${output}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify({ ...proof, ...(base ? { base } : {}), at: Date.now() }), { mode: 0o600, flag: "wx" });
  renameSync(temporary, output);
}

function record() {
  if (process.env.XUANWU_MANAGED_EXECUTION === "1") return; // 玄武派出去的，它自己知道
  if (!["claude", "codex", "pi-coding-agent", "antigravity"].includes(agent)) return;
  const input = JSON.parse(readFileSync(0, "utf8"));
  const kind = input.hook_event_name ?? input.hookEventName, event = EVENTS[kind], id = String(input.session_id ?? input.thread_id ?? input.conversationId ?? "");
  if (!/^[A-Za-z0-9._:-]{1,200}$/.test(id)) return;
  if (kind === "PreToolUse" || kind === "PostToolUse") {
    return input.tool_name === "Write" ? recordFileWrite(kind, id, input) : recordCommit(kind, id, input);
  }
  if (!event) return;
  if (event === "stop_at" && input.continuationActive === true) return;
  if (input.rootConversationId && input.rootConversationId !== id) return; // agy 自己开的子会话
  const file = join(DIR, `state-${agent}-${id}.json`);
  let old = {};
  try { old = JSON.parse(readFileSync(file, "utf8")); } catch { /* 头一回 */ }
  // Antigravity 一轮里会来好几次，只算第一次。编号回到 0 的是新的一轮，上一轮可能没等到停下就关了。
  if (agent === "antigravity" && event === "prompt_at" && input.invocationNum !== 0 && old.prompt_at > (old.stop_at ?? "")) return;
  const { end_at: _over, ...rest } = old;
  const next = { ...(event === "prompt_at" ? rest : old), session_id: id, cwd: String(input.cwd ?? process.cwd()).slice(0, 1000), [event]: new Date().toISOString() };
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(next), { mode: 0o600 });
  renameSync(`${file}.${process.pid}.tmp`, file);
}
try { record(); } catch { /* 记不成也不打扰 agent */ }
if (agent === "antigravity") process.stdout.write("{}\n");
