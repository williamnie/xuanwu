#!/usr/bin/env node
// ADR-XW-0099 2.11: report desktop claude / codex turns to the 玄武 hub so an unseen finish reaches the phone.
//
//   node session-hook.mjs claude|codex     hook entry: reads the hook payload on stdin, spools one report, returns at once
//   node session-hook.mjs --flush          background sender (spawned detached by the hook entry)
//
// Never blocks or disturbs the agent: no stdout, always exit 0, sending happens in a detached child.
import { spawn, execFileSync } from "node:child_process";
import { appendFileSync, closeSync, fstatSync, openSync, readSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { hostname, homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = process.env.XUANWU_AGENT_HOOK_DIR || join(homedir(), ".xuanwu", "agent-hooks");
const SPOOL = join(DIR, "spool.jsonl");
const MAX_AGE_MS = 24 * 3600_000;
const MAX_TEXT = 200_000;
const AGENTS = new Set(["claude", "codex", "pi-coding-agent", "antigravity"]);

function config() {
  try {
    const value = JSON.parse(readFileSync(join(DIR, "config.json"), "utf8"));
    return typeof value.hub === "string" && typeof value.token === "string" ? value : null;
  } catch { return null; }
}

function readStdin() {
  try { return readFileSync(0, "utf8"); } catch { return ""; }
}

function branch(cwd) {
  if (!cwd) return "";
  try {
    return execFileSync("git", ["-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"], { timeout: 800, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch { return ""; }
}

/** Fallback when the payload lacks last_assistant_message: last assistant text in the transcript tail. */
function lastReplyFromTranscript(path) {
  if (!path || !existsSync(path)) return "";
  try {
    const size = statSync(path).size;
    const text = readFileSync(path, "utf8").slice(size > 2_000_000 ? -2_000_000 : 0);
    const lines = text.trim().split("\n").reverse();
    for (const line of lines) {
      let row; try { row = JSON.parse(line); } catch { continue; }
      // claude: {type:"assistant", message:{content:[{type:"text",text}]}}
      if (row.type === "assistant" && Array.isArray(row.message?.content)) {
        const out = row.message.content.filter(c => c.type === "text").map(c => c.text).join("\n").trim();
        if (out) return out;
      }
      // codex: {type:"response_item", payload:{type:"message", role:"assistant", content:[{type:"output_text",text}]}}
      const p = row.payload;
      if (row.type === "response_item" && p?.type === "message" && p.role === "assistant" && Array.isArray(p.content)) {
        const out = p.content.map(c => c.text ?? "").join("\n").trim();
        if (out) return out;
      }
      // antigravity: {type:"PLANNER_RESPONSE", content:"..."}
      if (row.type === "PLANNER_RESPONSE" && typeof row.content === "string" && row.content.trim()) {
        return row.content.trim();
      }
    }
  } catch { /* unreadable transcript */ }
  return "";
}

// 只读取名称元数据。长日志的开头可能有首个名称，末尾可能有重命名。
function sessionTitle(agent, input, sessionId) {
  if (typeof input.session_title === "string" && input.session_title.trim()) return input.session_title;
  const codex = agent === "codex";
  const path = codex
    ? join(process.env.CODEX_HOME || join(homedir(), ".codex"), "session_index.jsonl")
    : input.transcript_path;
  if (!path) return "";
  let fd;
  try {
    fd = openSync(path, "r");
    const size = fstatSync(fd).size;
    const limit = codex ? 1024 * 1024 : 64 * 1024;
    const offsets = size <= limit ? [0] : [0, Math.max(limit, size - limit)];
    let custom = "", automatic = "";
    for (const offset of offsets) {
      const buf = Buffer.alloc(Math.min(size - offset, limit));
      const length = readSync(fd, buf, 0, buf.length, offset);
      for (const line of buf.toString("utf8", 0, length).split("\n")) {
        if (!line.includes(codex ? sessionId : 'Title"')) continue;
        let row; try { row = JSON.parse(line); } catch { continue; }
        if (codex) {
          if (row.id === sessionId && typeof row.thread_name === "string") custom = row.thread_name;
        } else if (!row.sessionId || row.sessionId === sessionId) {
          if (row.type === "custom-title" && typeof row.customTitle === "string") custom = row.customTitle;
          if (row.type === "ai-title" && typeof row.aiTitle === "string") automatic = row.aiTitle;
        }
      }
    }
    return custom || automatic;
  } catch { return ""; }
  finally { if (fd !== undefined) closeSync(fd); }
}

function toReport(agent, input) {
  const name = input.hook_event_name ?? input.hookEventName;
  const event = name === "UserPromptSubmit" || name === "PreInvocation" ? "prompt" : name === "Stop" ? "stop" : name === "SessionEnd" ? "end" : null;
  const sessionId = String(input.session_id ?? input.thread_id ?? input.conversationId ?? "");
  if (!event || !/^[A-Za-z0-9._:-]{1,200}$/.test(sessionId)) return null;
  if (agent === "antigravity" && event === "stop" && input.continuationActive === true) return null;
  const cwd = typeof input.cwd === "string" ? input.cwd : process.cwd();
  const transcriptPath = input.transcript_path ?? input.transcriptPath;
  const text = event === "prompt" ? String(input.prompt ?? input.lastUserInput ?? "")
    : event === "stop" ? String(input.last_assistant_message ?? "") || lastReplyFromTranscript(transcriptPath) : undefined;
  if (agent === "antigravity" && event === "prompt" && !text.trim()) return null;
  const title = sessionTitle(agent, input, sessionId).trim().slice(0, 500);
  return {
    ...(title ? { session_title: title } : {}),
    agent, event, session_id: sessionId, at: new Date().toISOString(),
    ...(input.turn_id ? { turn_id: String(input.turn_id).slice(0, 200) } : {}),
    machine: hostname().slice(0, 120), cwd: cwd.slice(0, 1000), branch: branch(cwd).slice(0, 200),
    ...(text === undefined ? {} : { text: text.slice(0, MAX_TEXT) })
  };
}

function hookEntry(agent) {
  const finish = () => { if (agent === "antigravity") process.stdout.write("{}\n"); };
  if (process.env.XUANWU_MANAGED_EXECUTION === "1") return finish(); // 玄武's own runs already have a run view.
  if (!config()) return finish();
  let input; try { input = JSON.parse(readStdin() || "{}"); } catch { return finish(); }
  const report = toReport(agent, input);
  if (!report) return finish();
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const stateFile = join(DIR, `state-${agent}-${report.session_id}.json`);
  let previous = {};
  try { previous = JSON.parse(readFileSync(stateFile, "utf8")); } catch {}
  // Antigravity PreInvocation 在一轮多工具调用中会重复触发，同一用户输入在 Stop 前只报一次 prompt。
  if (agent === "antigravity" && report.event === "prompt" && previous.last_prompt === report.text && !previous.stopped_since_prompt) {
    return finish();
  }
  // Local Stop evidence for safe herdr continuation; contains no prompt or reply.
  try { if (report.event === "prompt" || report.event === "stop") {
    const state = {
      ...previous, session_id: report.session_id, cwd: report.cwd,
      [report.event === "prompt" ? "prompt_at" : "stop_at"]: report.at,
      ...(agent === "antigravity"
        ? (report.event === "prompt" ? { last_prompt: report.text, stopped_since_prompt: false } : { stopped_since_prompt: true })
        : {})
    };
    const pending = `${stateFile}.${process.pid}.tmp`;
    // Keep the hook entry synchronous and short, like the report spool write.
    writeFileSync(pending, JSON.stringify(state), { mode: 0o600 });
    renameSync(pending, stateFile);
  } } catch { /* Local continuation evidence must not prevent the report spool. */ }
  appendFileSync(SPOOL, `${JSON.stringify(report)}\n`, { mode: 0o600 });
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--flush"], { detached: true, stdio: "ignore" });
  child.unref();
  finish();
}

function parseLines(text) {
  return text.split("\n").flatMap(line => { try { return line.trim() ? [JSON.parse(line)] : []; } catch { return []; } });
}

async function flush() {
  const cfg = config();
  if (!cfg || !existsSync(SPOOL)) return;
  // Claim the spool atomically; a concurrent flusher finds nothing and leaves.
  const claimed = join(DIR, `sending-${process.pid}-${Date.now()}.jsonl`);
  try { renameSync(SPOOL, claimed); } catch { return; }
  // Batches stranded by a crashed flusher are retried too.
  const files = [claimed, ...readdirSync(DIR).filter(f => f.startsWith("sending-") && join(DIR, f) !== claimed
    && Date.now() - statSync(join(DIR, f)).mtimeMs > 60_000).map(f => join(DIR, f))];
  const cutoff = Date.now() - MAX_AGE_MS;
  const reports = files.flatMap(f => parseLines(readFileSync(f, "utf8")))
    .filter(r => Date.parse(r.at) > cutoff)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  for (let i = 0; i < reports.length; i += 200) {
    try {
      const batch = reports.slice(i, i + 200);
      const post = body => fetch(new URL("/api/agent-sessions/report", cfg.hub), {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
        headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
        body: JSON.stringify(body)
      });
      let response = await post(batch);
      // 旧 hub 严格校验整个批次；去掉可选名称后仍可上报会话。
      if (response.status === 400 && batch.some(report => report.session_title)) {
        response = await post(batch.map(({ session_title, ...legacy }) => legacy));
      }
      // 4xx: revoked token or a report the hub rejects; retrying would never succeed.
      if (response.status >= 500) { appendFileSync(SPOOL, reports.slice(i).map(r => `${JSON.stringify(r)}\n`).join(""), { mode: 0o600 }); break; }
    } catch {
      appendFileSync(SPOOL, reports.slice(i).map(r => `${JSON.stringify(r)}\n`).join(""), { mode: 0o600 });
      break;
    }
  }
  for (const f of files) rmSync(f, { force: true });
}

const arg = process.argv[2];
try {
  if (arg === "--flush") await flush();
  else if (AGENTS.has(arg)) hookEntry(arg);
} catch { /* never surface errors to the agent */ }
process.exit(0);
