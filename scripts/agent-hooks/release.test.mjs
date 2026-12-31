// node --test scripts/agent-hooks/release.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { installHooks, installLocal } from "./settings.mjs";

const RELEASE = fileURLToPath(new URL("release.mjs", import.meta.url)), source = readFileSync(new URL("record-hook.mjs", import.meta.url), "utf8");
function lab(t) {
  const home = mkdtempSync(join(tmpdir(), "xw-release-hooks-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const at = name => join(home, name), read = name => existsSync(at(name)) ? readFileSync(at(name), "utf8") : null;
  const write = (name, text) => { mkdirSync(dirname(at(name)), { recursive: true }); writeFileSync(at(name), text); };
  const run = (act, ok = true) => {
    const got = spawnSync(process.execPath, [RELEASE, act, at("owned")], { env: { HOME: home, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
    assert.equal(got.status === 0, ok, got.stdout + got.stderr);
    return got.stdout + got.stderr;
  };
  return { home, at, read, write, run, claude: ".claude/settings.json", codex: ".codex/hooks.json", agy: ".gemini/config/hooks.json", hook: ".xuanwu/agent-hooks/session-hook.mjs" };
}
const text = value => JSON.stringify(value, null, 2) + "\n";

test("卸载只拿走安装包加的，原来的设置、别人的钩子和记录都在", t => {
  const x = lab(t), mine = text({ model: "opus", hooks: { Stop: [{ hooks: [{ type: "command", command: "echo mine" }] }] } });
  x.write(x.claude, mine);
  mkdirSync(x.at(".codex")); mkdirSync(x.at(".gemini/config"), { recursive: true });
  x.run("install");
  for (const name of [x.claude, x.codex, x.agy]) assert.match(x.read(name), /xuanwu-session-hook/);
  x.write(".xuanwu/agent-hooks/state-codex-s1.json", "{}");
  x.run("install");
  x.run("remove");
  assert.equal(x.read(x.claude), mine);
  assert.deepEqual([x.read(x.codex), x.read(x.agy), x.read(x.hook)], [null, null, null]);
  assert.equal(x.read(".xuanwu/agent-hooks/state-codex-s1.json"), "{}");
  x.run("remove"); // 再来一次也没事
  assert.equal(x.read(x.claude), mine);
});

test("原来老玄武的上报钩子，退回后一字不差", t => {
  const x = lab(t);
  mkdirSync(x.at(".codex")); mkdirSync(x.at(".claude"));
  installHooks({ home: x.home, node: process.execPath, hub: "http://hub.invalid", token: "secret", source: "// 老玄武的上报脚本\n" });
  const names = [x.claude, x.codex, x.hook, ".xuanwu/agent-hooks/config.json"], before = names.map(x.read);
  x.run("install");
  assert.equal(x.read(x.hook), source);
  x.run("install");
  x.run("remove");
  assert.deepEqual(names.map(x.read), before);
});

test("原来就用源码装过的本机记录不算安装包的，卸载后照旧", t => {
  const x = lab(t);
  mkdirSync(x.at(".codex"));
  installLocal({ home: x.home, node: process.execPath, source, commitEvidence: true });
  const before = [x.read(x.codex), x.read(x.hook)];
  x.run("install"); x.run("remove");
  assert.deepEqual([x.read(x.codex), x.read(x.hook)], before);
});

test("装完以后主人改过的不动：换了脚本、改了那条钩子、又加了自己的", t => {
  const x = lab(t);
  mkdirSync(x.at(".codex"));
  x.run("install");
  const value = JSON.parse(x.read(x.codex));
  value.hooks.Stop[0].hooks[0].timeout = 30;
  value.hooks.Stop[0].hooks.push({ type: "command", command: "echo later" });
  x.write(x.codex, text(value));
  x.write(x.hook, "// 主人自己改过\n");
  x.run("remove");
  const after = JSON.parse(x.read(x.codex));
  assert.deepEqual(after.hooks, { Stop: value.hooks.Stop });
  assert.equal(x.read(x.hook), "// 主人自己改过\n");
});

test("跑不起来的旧钩子被换掉的，卸载时放回去；换过 Node 路径也认得自己加的", t => {
  const x = lab(t), stale = { type: "command", command: `'/没有了/node' '${x.at(x.hook)}' codex # xuanwu-session-hook`, timeout: 5 };
  const before = text({ hooks: { Stop: [{ hooks: [stale] }] } });
  x.write(x.codex, before);
  x.run("install");
  assert.doesNotMatch(x.read(x.codex), /没有了/);
  // 像是升级了 Node：原来那条指向不存在的程序，再装一次会换成新的。
  const ledger = JSON.parse(x.read("owned/ledger.json")), moved = "/旧的/node";
  x.write("owned/ledger.json", JSON.stringify({ ...ledger, nodes: [moved] }));
  x.write(x.codex, x.read(x.codex).replaceAll(process.execPath, moved));
  x.run("install");
  x.run("remove");
  assert.equal(x.read(x.codex), before);
});

test("设置写坏了就停下说明，什么都不改，修好后还能接着卸", t => {
  const x = lab(t);
  mkdirSync(x.at(".codex"));
  x.run("install");
  const good = x.read(x.codex);
  x.write(x.codex, "{broken");
  assert.match(x.run("remove", false), /hooks\.json/);
  assert.equal(x.read(x.codex), "{broken");
  assert.equal(x.read(x.hook), source);
  x.write(x.codex, good);
  x.run("remove");
  assert.deepEqual([x.read(x.codex), x.read(x.hook), x.read("owned/ledger.json")], [null, null, null]);
});
