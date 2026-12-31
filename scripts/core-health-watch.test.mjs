// 只在临时 HOME 里跑，launchctl、systemctl、curl、Bun 都用假程序。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = fileURLToPath(new URL("./core-service.sh", import.meta.url));
const watch = fileURLToPath(new URL("./core-health-watch.sh", import.meta.url));

function fixture(t, system = "Darwin") {
  const home = mkdtempSync(join(tmpdir(), "xw health-"));
  t.after(() => rmSync(home, { force: true, recursive: true }));
  const at = name => join(home, name);
  const write = (name, value, mode = 0o600) => {
    mkdirSync(dirname(at(name)), { recursive: true });
    writeFileSync(at(name), value, { mode });
  };
  const read = name => existsSync(at(name)) ? readFileSync(at(name), "utf8") : "";
  const fake = (name, body) => write("bin/" + name, "#!/bin/bash\nset -eu\n" + body + "\n", 0o755);
  fake("uname", "echo " + system);
  fake("plutil", '[[ $1 = -lint ]]');
  fake("node", "exit 0");
  fake("sleep", "exit 0");
  fake("git", `case "$3" in
    archive) cd "$HOME/fixture"; tar cf - backend-ts scripts ;;
    rev-parse) echo aaaaaaaa ;;
    diff) exit 0 ;;
    *) exit 11 ;;
  esac`);
  fake("systemctl", 'echo "$*" >> "$HOME/services"');
  fake("journalctl", 'echo \'{"event":"node.connected"}\'');
  fake("launchctl", `echo "$*" >> "$HOME/services"
    case "$1" in
      print)
        [[ \${2##*/} = xuanwu-core && -s "$HOME/pid" ]] || exit 1
        echo "state = running"
        echo "path = $HOME/Library/LaunchAgents/xuanwu-core.plist"
        echo "working directory = $HOME/.xuanwu/\${APP_NAME:-core-app}/backend-ts"
        echo "pid = $(cat "$HOME/pid")"
        echo "private=don't-log-service-settings"
        ;;
      bootout) [[ \${2##*/} != xuanwu-core ]] || : > "$HOME/pid" ;;
      bootstrap) [[ \${3##*/} != xuanwu-core.plist ]] || echo 71 > "$HOME/pid" ;;
      kill) test -s "$HOME/.xuanwu/logs/xuanwu-core-health.log"; echo "$*" >> "$HOME/kills" ;;
      kickstart) echo "unexpected kickstart" >> "$HOME/kills" ;;
    esac`);
  fake("curl", `echo "$*" >> "$HOME/probes"
    if [[ $* != *"/api/alive"* ]]; then exit 7; fi
    [[ -z "\${SWAP:-}" ]] || echo "$SWAP" > "$HOME/pid"
    [[ -z "\${STOP:-}" ]] || : > "$HOME/pid"
    if [[ \${HEALTH:-good} = good ]]; then echo '{"ok":true}'; else
      echo "do-not-log-the-body"
      [[ $HEALTH = wrong-body ]] || exit 28
    fi`);
  fake("ps", "echo '99.9 1234 00:30 R'");
  fake("date", '[[ "$*" = "+%s" ]] && echo "$NOW" || echo 2026-12-31T00:00:00Z');
  fake("bun", "echo fallback >> \"$HOME/bun-runs\"");
  const pinned = ".xuanwu/runtime/bun-1.5.0/bin/bun";
  write(pinned, '#!/bin/bash\necho pinned >> "$HOME/bun-runs"\n', 0o755);
  write("override", '#!/bin/bash\necho override >> "$HOME/bun-runs"\n', 0o755);
  write(".xuanwu/core-node/node.json", "{}");
  write("fixture/backend-ts/package.json", "{}");
  write("fixture/scripts/core-health-watch.sh", "# fixture");
  const run = (cmd, args, extra = {}, success = true) => {
    const res = spawnSync("/bin/bash", [cmd, ...args], {
      env: { HOME: home, PATH: at("bin") + ":/usr/bin:/bin", NOW: "100000", ...extra },
      timeout: 10000, encoding: "utf8"
    });
    if (success) assert.equal(res.status, 0, res.stderr + res.stdout);
    else assert.notEqual(res.status, 0);
  };
  const probe = (extra = {}) => run(watch, [], { HEALTH: "timeout", ...extra });
  const misses = (count, extra) => { for (let i = 0; i < count; i++) probe(extra); };
  const kills = () => read("kills").split("\n").filter(Boolean);
  return { run, write, read, at, pinned, probe, misses, kills };
}

test("Mac 中枢用专属 Bun 安装并注册独立守护，手动停和更新先卸守护", t => {
  const f = fixture(t);
  const agents = "Library/LaunchAgents/";
  f.run(script, ["install", "hub"]);
  assert.equal(f.read("bun-runs"), "pinned\n");
  assert.ok(f.read(agents + "xuanwu-core.plist").includes(f.at(f.pinned)));
  assert.ok(f.read(agents + "xuanwu-core.plist").includes("<key>PATH</key><string>" + dirname(f.at(f.pinned)) + ":"));
  const health = f.read(agents + "xuanwu-core-health.plist");
  assert.match(health, /StartInterval<\/key>\s*<integer>15<\/integer>/);
  assert.ok(health.includes(f.at(".xuanwu/core-app/scripts/core-health-watch.sh")));
  assert.doesNotMatch(health, /core-home|EnvironmentVariables|bun<\/string>|KeepAlive/);
  assert.match(f.read("services"), /bootstrap .*xuanwu-core-health.plist/);
  f.write("services", "");
  f.run(script, ["install", "hub"], { XUANWU_BUN: f.at("override") });
  assert.equal(f.read("bun-runs"), "pinned\noverride\n");
  assert.ok(f.read(agents + "xuanwu-core.plist").includes(f.at("override")));
  assert.match(f.read("services"), /bootout .*xuanwu-core-health\n[^]*bootout .*xuanwu-core\n/);
  f.write("services", "");
  f.run(script, ["stop", "hub"]);
  assert.match(f.read("services"), /bootout .*xuanwu-core-health\n[^]*bootout .*xuanwu-core\n/);
  assert.match(f.read("services"), /disable .*xuanwu-core-health\n/);
});

test("Linux 节点用专属 Bun，不额外安装 3570 探针；未准备专属版本时兼容旧安装", t => {
  const f = fixture(t, "Linux");
  const unit = ".config/systemd/user/xuanwu-core-node.service";
  f.run(script, ["install", "node"]);
  assert.equal(f.read("bun-runs"), "pinned\n");
  assert.ok(f.read(unit).includes('ExecStart="' + f.at(f.pinned) + '" run src/core/packages/node/main.ts'));
  assert.ok(f.read(unit).includes('Environment="PATH=' + dirname(f.at(f.pinned)) + ':'));
  assert.doesNotMatch(f.read("services") + f.read("probes"), /health|3570/);
  rmSync(f.at(f.pinned));
  f.run(script, ["install", "node"]);
  assert.ok(f.read(unit).includes(f.at("bin/bun")));
  assert.equal(f.read("bun-runs"), "pinned\nfallback\n");
});

test("显式运行时路径无效时拒绝安装，原服务不动", t => {
  const f = fixture(t);
  for (const path of ["relative/bun", f.at("absent"), f.at("bin"), f.at("fixture/backend-ts/package.json")])
    f.run(script, ["install", "hub"], { XUANWU_BUN: path }, false);
  assert.equal(f.read("services") + f.read("bun-runs"), "");
});

test("同一进程连续四次无响应才处理，健康恢复和换 PID 都清零，只记录白名单现场", t => {
  const f = fixture(t);
  f.write("pid", "123\n");
  f.write(".xuanwu/core-app/COMMIT", "aabbccdd\n");
  f.misses(3);
  f.probe({ HEALTH: "good" });
  f.misses(3);
  f.write("pid", "456\n");
  f.misses(3);
  assert.deepEqual(f.kills(), []);
  f.probe({ HEALTH: "wrong-body" });
  assert.match(f.read("probes"), /--noproxy \* .*127\.0\.0\.1:3570\/api\/alive/);
  assert.deepEqual(f.kills(), ["kill SIGKILL gui/" + process.getuid() + "/xuanwu-core"]);
  const log = f.read(".xuanwu/logs/xuanwu-core-health.log");
  assert.match(log, /pid=456/);
  assert.match(log, /aabbccdd/);
  assert.doesNotMatch(log, /do-not-log-the-body|don't-log-service-settings/);
});

test("保护停服、升级、非本应用、其他 PID；禁止启动已卸载的服务", t => {
  const f = fixture(t);
  f.misses(4);
  f.write("pid", "123\n");
  f.misses(4, { APP_NAME: "different-app" });
  f.misses(3);
  f.probe({ SWAP: "456" });
  f.misses(3);
  f.probe({ STOP: "1" });
  assert.deepEqual(f.kills(), []);
  assert.doesNotMatch(f.read("services"), /kickstart|bootstrap|enable/);
});

test("重启限频同时落实 5 分钟冷却、每小时最多三次，正常一次也不重置额度", t => {
  const f = fixture(t);
  for (let i = 0; i < 4; i++) {
    f.write("pid", String(100 + i) + "\n");
    const now = 100000 + i * 301;
    f.misses(4, { NOW: String(now) });
    f.probe({ HEALTH: "good", NOW: String(now + 1) });
    f.misses(4, { NOW: String(now + 10) });
    assert.equal(f.kills().length, Math.min(3, i + 1));
  }
  f.misses(4, { NOW: "103700" });
  assert.equal(f.kills().length, 4);
});
