#!/usr/bin/env node
import { homedir, hostname } from "node:os";
import { readFileSync } from "node:fs";
import { installHooks, installLocal, uninstallHooks } from "./settings.mjs";

async function main() {
  const home = process.env.XUANWU_INSTALL_HOME || homedir();
  const args = process.argv.slice(2);
  const flag = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
  if (args.includes("--uninstall")) {
    uninstallHooks(home);
    console.log("已移除玄武会话 hook；hub 上的上报令牌请在桌面端「设备」里吊销。");
    return;
  }
  if (args.includes("--local")) {
    const added = installLocal({ home, node: process.execPath, source: readFileSync(new URL("record-hook.mjs", import.meta.url), "utf8"),
      commitEvidence: args.includes("--commit-evidence") });
    console.log(`会话记录的 hook 是新的了${added.length ? `；给 ${added.join("、")} 新登记了，重开会话才生效${added.includes("codex") ? "，Codex 里要信任一次" : ""}` : ""}`);
    return;
  }
  if (!flag("--hub")) throw new Error("usage: install.mjs --local | --hub <http(s)://host:port> [--token <report token>] | --uninstall");
  const hub = new URL(flag("--hub")).origin;
  let token = flag("--token");
  if (!token) {
    const admin = flag("--hub-token") || process.env.XUANWU_AUTH_TOKEN;
    if (!admin) throw new Error("need --token, or --hub-token / XUANWU_AUTH_TOKEN to mint one");
    const res = await fetch(new URL("/api/agent-sessions/tokens", hub), { method: "POST", redirect: "error",
      headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" }, body: JSON.stringify({ machine: hostname() }) });
    if (!res.ok) throw new Error(`hub refused to mint a token: ${res.status}`);
    token = (await res.json()).token;
  }
  installHooks({ home, node: process.execPath, hub, token, source: readFileSync(new URL("session-hook.mjs", import.meta.url), "utf8") });
  console.log(`已安装玄武会话 hook。请重开会话，并在 Codex 中信任新 hook。`);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
