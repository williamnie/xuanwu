#!/usr/bin/env node
// ADR-XW-0099 2.11: install the 玄武 session hook into Claude Code and Codex on this dev machine.
//
//   node scripts/agent-hooks/install.mjs --hub http://192.168.50.243:3008 [--token xw_device_…]
//   node scripts/agent-hooks/install.mjs --uninstall
//
// Without --token a report-only token is minted with the hub's desktop token (XUANWU_AUTH_TOKEN or --hub-token).
// Existing hooks (Orca etc.) are never touched; ours carry a marker so uninstall removes exactly them.
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MARKER = "xuanwu-session-hook";
const HOME = process.env.XUANWU_INSTALL_HOME || homedir();
const DIR = join(HOME, ".xuanwu", "agent-hooks");
const HOOK = join(DIR, "session-hook.mjs");
const CLAUDE = join(HOME, ".claude", "settings.json");
const CODEX = join(HOME, ".codex", "hooks.json");
const EVENTS = { claude: ["UserPromptSubmit", "Stop", "SessionEnd"], codex: ["UserPromptSubmit", "Stop"] };

const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const quote = value => `'${value.replaceAll("'", `'\\''`)}'`;

function readJson(path) {
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, "utf8"));
}
function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path)) copyFileSync(path, `${path}.bak-xuanwu`);
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}
const ours = group => (group?.hooks ?? []).some(hook => String(hook.command ?? "").includes(MARKER));

function strip(settings) {
  for (const [event, groups] of Object.entries(settings.hooks ?? {})) {
    const kept = groups.filter(group => !ours(group));
    if (kept.length) settings.hooks[event] = kept; else delete settings.hooks[event];
  }
  return settings;
}
function add(settings, agent) {
  settings.hooks ??= {};
  for (const event of EVENTS[agent]) {
    const command = `${quote(process.execPath)} ${quote(HOOK)} ${agent} # ${MARKER}`;
    settings.hooks[event] = [...(settings.hooks[event] ?? []), { hooks: [{ type: "command", command, timeout: 5 }] }];
  }
  return settings;
}

async function mint(hub) {
  const token = flag("--hub-token") || process.env.XUANWU_AUTH_TOKEN;
  if (!token) throw new Error("need --token, or --hub-token / XUANWU_AUTH_TOKEN to mint one");
  const response = await fetch(new URL("/api/agent-sessions/tokens", hub), {
    method: "POST", redirect: "error",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ machine: hostname() })
  });
  if (!response.ok) throw new Error(`hub refused to mint a token: ${response.status} ${await response.text()}`);
  return (await response.json()).token;
}

async function main() {
  if (args.includes("--uninstall")) {
    for (const path of [CLAUDE, CODEX]) if (existsSync(path)) writeJson(path, strip(readJson(path)));
    rmSync(DIR, { recursive: true, force: true });
    console.log("已移除玄武会话 hook；hub 上的上报令牌请在桌面端「设备」里吊销。");
    return;
  }
  const hubArg = flag("--hub");
  if (!hubArg) throw new Error("usage: install.mjs --hub <http(s)://host:port> [--token <report token>] | --uninstall");
  const hub = new URL(hubArg).origin;
  const token = flag("--token") || await mint(hub);
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  copyFileSync(join(dirname(fileURLToPath(import.meta.url)), "session-hook.mjs"), HOOK);
  writeFileSync(join(DIR, "config.json"), `${JSON.stringify({ hub, token }, null, 2)}\n`, { mode: 0o600 });
  chmodSync(join(DIR, "config.json"), 0o600);
  writeJson(CLAUDE, add(strip(readJson(CLAUDE)), "claude"));
  if (existsSync(dirname(CODEX))) writeJson(CODEX, add(strip(readJson(CODEX)), "codex"));
  console.log([
    `已安装玄武会话 hook → ${hub}`,
    `  claude: ${CLAUDE}（${EVENTS.claude.join(" / ")}）`,
    existsSync(dirname(CODEX)) ? `  codex:  ${CODEX}（${EVENTS.codex.join(" / ")}）；codex 下次启动会请你信任新 hook` : "  codex:  未找到 ~/.codex，跳过",
    "  已经开着的会话要重开才会生效。"
  ].join("\n"));
}

main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
