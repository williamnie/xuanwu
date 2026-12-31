#!/usr/bin/env node
// 安装包专用：登记本机会话时先记下原来的样子，卸载时只收回自己加的。node release.mjs install|remove <账本目录>
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { isDeepStrictEqual as same } from "node:util";
import { agySettings, atomicWrite, command, installLocal, layout, MARKER, own, read, saveSettings, settings } from "./settings.mjs";

const AGENTS = ["claude", "codex", "antigravity"];
const hash = text => createHash("sha256").update(text).digest("hex");
const open = (paths, agent) => agent === "antigravity" ? agySettings(paths[agent]) : settings(paths[agent]);
/** 每家把各事件的钩子放在哪一层。agy 单独占一组，另两家和别人的混着放。 */
const events = (value, agent) => (agent === "antigravity" ? value[MARKER] : value.hooks) ?? {};
const hooksIn = (list, agent) => !Array.isArray(list) ? [] : agent === "antigravity" ? list : list.flatMap(group => group?.matcher || !Array.isArray(group?.hooks) ? [] : group.hooks);
const mine = (one, agent, hook, nodes) => nodes.some(node => same(one, { type: "command", command: command(node, hook, agent), timeout: 5 }));
const runs = one => existsSync(/^'([^']+)' /.exec(one.command)?.[1] ?? "");

export function install({ home, node, dir, source }) {
  const { hook, paths } = layout(home), file = join(dir, "ledger.json");
  const ledger = JSON.parse(read(file) ?? "null") ?? { nodes: [], written: [], script: null, source: existsSync(join(home, ".xuanwu/core-app")), before: {} };
  const script = read(hook);
  // 不是上次写的，就是装之前就有的，或者后来别人换过的。
  if (script !== null && !ledger.written.includes(hash(script))) ledger.script = script;
  for (const agent of AGENTS) {
    const value = open(paths, agent), found = events(value, agent);
    const before = ledger.before[agent] ??= { file: existsSync(paths[agent]), group: agent === "antigravity" ? MARKER in value : "hooks" in value, own: {} };
    for (const [event, list] of Object.entries(found)) for (const one of hooksIn(list, agent)) {
      if (own(one) && !mine(one, agent, hook, ledger.nodes) && !before.own[event]?.some(old => same(old, one))) (before.own[event] ??= []).push(one);
    }
  }
  if (!ledger.nodes.includes(node)) ledger.nodes.push(node);
  if (!ledger.written.includes(hash(source))) ledger.written.push(hash(source));
  // 账先记好再动手，中途断了也知道哪些是自己加的。
  atomicWrite(file, JSON.stringify(ledger, null, 2) + "\n", 0o600);
  return installLocal({ home, node, source });
}

/** 返回 false 是源码安装还在用，先留着。 */
export function remove({ home, dir }) {
  const { hook, paths } = layout(home), file = join(dir, "ledger.json"), ledger = JSON.parse(read(file) ?? "null");
  if (!ledger) return true;
  if (!ledger.source && existsSync(join(home, ".xuanwu/core-app"))) return false;
  const plans = [];
  let used = existsSync(paths["pi-coding-agent"]);
  for (const agent of AGENTS) {
    const value = open(paths, agent), found = events(value, agent), before = ledger.before[agent];
    let changed = false;
    for (const [event, list] of Object.entries(found)) {
      const old = before?.own[event] ?? [], added = one => mine(one, agent, hook, ledger.nodes) && !old.some(prior => same(prior, one));
      if (!before || !hooksIn(list, agent).some(added)) continue;
      const kept = agent === "antigravity" ? list.filter(one => !added(one)) : list.flatMap(group => {
        if (group?.matcher || !Array.isArray(group?.hooks) || !group.hooks.some(added)) return [group];
        const hooks = group.hooks.filter(one => !added(one));
        return hooks.length ? [{ ...group, hooks }] : [];
      });
      // 当时跑不起来、被换掉的放回去。还跑得起来却不见了的，是主人自己删的。
      const lost = old.filter(one => !runs(one) && !hooksIn(kept, agent).some(now => same(now, one)));
      const next = [...kept, ...agent === "antigravity" ? lost : lost.map(one => ({ hooks: [one] }))];
      if (next.length) found[event] = next; else delete found[event];
      changed = true;
    }
    used ||= Object.values(found).some(list => (agent === "antigravity" ? [list] : [list?.flatMap?.(group => group?.hooks ?? [])]).some(hooks => Array.isArray(hooks) && hooks.some(own)));
    if (!changed) continue;
    if (!Object.keys(found).length && !before.group) delete value[agent === "antigravity" ? MARKER : "hooks"];
    plans.push([paths[agent], value, !before.file && !Object.keys(value).length]);
  }
  // 都读得懂才开始写。
  for (const [path, value, empty] of plans) if (empty) rmSync(path); else saveSettings(path, value);
  const script = read(hook);
  if (script !== null && ledger.written.includes(hash(script))) {
    if (ledger.script !== null) { if (ledger.script !== script) atomicWrite(hook, ledger.script, 0o600); }
    else if (!used) rmSync(hook);
  }
  rmSync(file);
  return true;
}

const [, , act, dir] = process.argv;
try {
  if (!dir || act !== "install" && act !== "remove") throw new Error("usage: release.mjs install|remove <dir>");
  const home = homedir(), at = resolve(dir);
  if (act === "install") {
    const added = install({ home, node: process.execPath, dir: at, source: readFileSync(new URL("record-hook.mjs", import.meta.url), "utf8") });
    console.log(`会话记录的 hook 是新的了${added.length ? `；给 ${added.join("、")} 新登记了，重开会话才生效${added.includes("codex") ? "，Codex 里要信任一次" : ""}` : ""}`);
  } else console.log(remove({ home, dir: at }) ? "会话钩子已还原，原来的记录没动" : "源码安装还在用会话钩子，先留着");
} catch (error) { console.error(error.message); process.exitCode = 1; }
