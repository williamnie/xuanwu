#!/usr/bin/env node
// 新玄武用的 hook：主人自己的 Codex、Claude 开工、停下时，在本机记一笔时间和目录。
// 不联网，不读配置，不留说过的话。玄武要看内容，由这台上的节点去读它们自己存的对话。
//   node session-hook.mjs claude|codex|pi-coding-agent|antigravity     事件从标准输入来
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const DIR = process.env.XUANWU_AGENT_HOOK_DIR || join(homedir(), ".xuanwu", "agent-hooks");
const EVENTS = { UserPromptSubmit: "prompt_at", PreInvocation: "prompt_at", Stop: "stop_at", SessionEnd: "end_at" };
const agent = process.argv[2];

function record() {
  if (process.env.XUANWU_MANAGED_EXECUTION === "1") return; // 玄武派出去的，它自己知道
  if (!["claude", "codex", "pi-coding-agent", "antigravity"].includes(agent)) return;
  const input = JSON.parse(readFileSync(0, "utf8"));
  const event = EVENTS[input.hook_event_name ?? input.hookEventName], id = String(input.session_id ?? input.thread_id ?? input.conversationId ?? "");
  if (!event || !/^[A-Za-z0-9._:-]{1,200}$/.test(id)) return;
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
