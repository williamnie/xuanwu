import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const installer = new URL('./install-release.sh', import.meta.url).pathname;
const read = file => readFileSync(file, 'utf8');
function write(file, text) {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, text, { mode: 0o700 });
}

// 两种系统都只在临时 HOME 里跑，服务命令用文件模拟启停和本次启动的结果。
function machine(t, os) {
  const home = mkdtempSync(join(tmpdir(), '玄武 install & test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const path = name => join(home, name);
  const bin = path('tools');
  const app = path('.xuanwu/core-release/app');
  const data = path('.xuanwu/core-home/xuanwu.db');
  const mac = os === 'Darwin';
  const unit = name => path(mac ? 'Library/LaunchAgents/' + name + '.plist' : '.config/systemd/user/' + name + '.service');
  const hub = mac ? 'xuanwu-core' : 'xuanwu-core-hub';
  const fake = (name, body) => write(join(bin, name), '#!/bin/sh\nset -e\n' + body + '\n');
  fake('uname', 'if [ "$1" = -m ]; then echo arm64; else echo ' + os + '; fi');
  fake('sleep', 'exit 0');
  fake('loginctl', 'echo yes');
  fake('plutil', process.platform === 'darwin' ? 'exec /usr/bin/plutil "$@"' : '[ "$1" = -lint ]');
  fake('curl', `
    while [ "$#" -gt 0 ]; do
      case "$1" in
        -o) shift; out="$1" ;;
        https://github.com/*) cp "$HOME/release/$(basename "$1")" "$out"; exit ;;
        http://127.0.0.1:3570/*) test -f "$HOME/healthy" || exit 7; echo '{"ok":true}'; exit ;;
      esac
      shift
    done
    exit 7`);
  const service = `
    echo "$*" >> "$HOME/calls"
    [ "$1" != --user ] || shift
    for last in "$@"; do :; done
    name=$(basename "$last" .plist | sed 's/[.]service$//')
    case "$1" in
      print-disabled) echo '"com.xiaobei.xuanwu" => disabled' ;;
      print|is-active|is-enabled) test -f "$HOME/on-$name" || exit 1; echo 'pid = 123' ;;
      disable|bootout|stop)
        rm -f "$HOME/on-$name"
        if [ "$name" = "$HUB" ]; then rm -f "$HOME/healthy"; fi ;;
      bootstrap|enable|start)
        if [ "$1" = enable ] && [ "$2" != --now ]; then exit; fi
        if [ "$name" = "$HUB" ] && grep -q "$FAIL" "$APP/xuanwu.release"; then exit 1; fi
        touch "$HOME/on-$name"
        case "$name" in
          "$HUB")
            "$APP/xuanwu" --version >> "$HOME/starts"
            if grep -q "$BROKEN" "$APP/xuanwu.release"; then
              mkdir -p "$HOME/.xuanwu/core-home"
              echo damaged > "$HOME/.xuanwu/core-home/xuanwu.db"
            else touch "$HOME/healthy"; fi ;;
          xuanwu-core-node)
            if ! grep -q "$BROKEN" "$APP/xuanwu.release"; then
              echo '{"event":"node.connected"}' >> "$HOME/.xuanwu/logs/$name.log"
            fi ;;
        esac ;;
    esac`;
  fake('launchctl', service);
  fake('systemctl', service);
  function release(version) {
    const asset = 'xuanwu_' + os.toLowerCase() + '_arm64.tar.gz';
    const pkg = path('pkg');
    write(join(pkg, 'xuanwu'), '#!/bin/sh\necho xuanwu ' + version + '\n');
    write(join(pkg, 'xuanwu.release'), version + '\nrevision\nbun-' + os.toLowerCase() + '-arm64\n');
    write(join(pkg, 'install-release.sh'), read(installer));
    write(join(pkg, 'skills/issue-loop/SKILL.md'), version);
    write(path('release/release.json'), JSON.stringify({
      version, revision: 'revision', source_of_truth: 'xuanwu.db', storage_compatibility: 'core-home'
    }, null, 2));
    execFileSync('tar', ['-czf', path('release/' + asset), '-C', pkg, '.']);
    write(path('release/checksums.txt'), [asset, 'release.json'].map(name =>
      createHash('sha256').update(readFileSync(path('release/' + name))).digest('hex') + '  ' + name + '\n').join(''));
  }
  release('v1.0.0');
  function run(args = [], extra = {}, input = '', success = true) {
    // 无参数时模拟 curl | bash，卸载和退回使用装好后的那份脚本。
    const offline = ['uninstall', 'restore-old'].includes(args[0]);
    const file = offline ? join(app, 'install-release.sh') : installer;
    const piped = !args.length && !input;
    const result = spawnSync('/bin/bash', piped ? [] : [file, ...args], {
      env: { HOME: home, USER: 'tester', PATH: bin + ':/usr/bin:/bin', TMPDIR: home,
        APP: app, HUB: hub, BROKEN: 'never', FAIL: 'never', XUANWU_VERIFY_ATTESTATION: 'skip', ...extra },
      cwd: home, input: piped ? read(file) : input, encoding: 'utf8', timeout: 20000
    });
    const output = result.stdout + result.stderr;
    assert.ifError(result.error);
    assert.equal(result.status === 0, success, output);
    return output;
  }
  return { path, app, data, unit, hub, release, run };
}

for (const os of ['Darwin', 'Linux']) {
  test(os + ' 新装、原命令升级、启动失败恢复程序和数据、离线卸载保留数据', t => {
    const { path, app, data, unit, hub, release, run } = machine(t, os);
    assert.match(run(), /127\.0\.0\.1:3570/);
    const service = read(unit(hub));
    if (os === 'Darwin') {
      assert.match(service, /<key>ProcessType<\/key>\s*<string>Interactive<\/string>/);
      assert.match(service, /&amp; test-/);
      assert.match(service, /<string>hub<\/string>/);
    } else assert.match(service, /ExecStart=.*xuanwu" hub/);
    assert.ok(!existsSync(path('.local/state/xuanwu')));
    write(data, 'original');
    release('v1.1.0');
    assert.match(run(), /v1\.1\.0/);
    assert.equal(read(data), 'original');
    assert.equal(read(path('.xuanwu/core-release/previous/data/xuanwu.db')), 'original');
    assert.match(read(path('.xuanwu/core-release/previous/app/xuanwu.release')), /^v1\.0\.0/);
    release('v1.2.0');
    assert.match(run([], { BROKEN: 'v1.2.0' }, '', false), /退回/);
    assert.match(read(path('starts')), /v1\.2\.0\nxuanwu v1\.1\.0\n$/);
    assert.equal(read(join(app, 'skills/issue-loop/SKILL.md')), 'v1.1.0');
    assert.equal(read(data), 'original');
    assert.ok(existsSync(path('healthy')));
    assert.match(run([], { FAIL: 'v1.2.0' }, '', false), /退回/);
    assert.ok(existsSync(path('healthy')));
    rmSync(path('release'), { recursive: true });
    run(['uninstall']);
    assert.ok(!existsSync(unit(hub)) && !existsSync(app) && !existsSync(path('healthy')));
    assert.equal(read(data), 'original');
  });

  test(os + ' 换掉 v0.4.x 前要确认，启动失败和主动退回都能开回原服务', t => {
    const { path, unit, hub, run } = machine(t, os);
    const old = (os === 'Darwin' ? ['.core', '.agentic', '.web', '.updater'] : ['-core', '-agentic', '-web', '-updater'])
      .map(suffix => (os === 'Darwin' ? 'com.xiaobei.xuanwu' : 'xuanwu') + suffix);
    for (const name of old) {
      write(unit(name), 'serve --role core');
      write(path('on-' + name), '');
    }
    const retired = os === 'Darwin' ? 'com.xiaobei.xuanwu' : 'xuanwu';
    write(unit(retired), 'disabled before migration');
    write(path('.local/bin/xuanwu'), '#!/bin/sh\necho xuanwu v0.4.3\n');
    const db = path('.local/state/xuanwu/runner.db');
    write(db, 'old');
    assert.match(run([], {}, '', false), /没有确认/);
    const declined = run([], {}, 'n\n', false);
    assert.match(declined, /老玄武/);
    assert.match(declined, /保留/);
    assert.ok(!existsSync(unit(hub)));
    for (const name of old) assert.ok(existsSync(path('on-' + name)));
    run(['--yes'], { BROKEN: 'v1.0.0' }, '', false);
    for (const name of old) assert.ok(existsSync(path('on-' + name)));
    assert.match(run([], {}, 'y\n'), /restore-old/);
    for (const name of old) assert.ok(!existsSync(path('on-' + name)));
    run();
    run(['restore-old']);
    for (const name of old) {
      assert.ok(existsSync(path('on-' + name)));
      assert.equal(read(unit(name)), 'serve --role core');
    }
    assert.equal(read(db), 'old');
    assert.ok(!existsSync(path('on-' + retired)));
    assert.match(read(path('.local/bin/xuanwu')), /v0\.4\.3/);
    assert.ok(!existsSync(path('healthy')));
  });
}

test('只装干活端，配对不进服务文件，升级不能把上一次的连接日志当成功', t => {
  const { path, unit, hub, run, release } = machine(t, 'Linux');
  const pair = 'xuanwu://pair?hub=http://192.168.1.2:3572&token=xw_test';
  run(['node'], {}, '', false);
  const output = run(['node'], { XUANWU_PAIR: pair });
  const service = read(unit('xuanwu-core-node'));
  assert.doesNotMatch(output + service, /xw_test/);
  assert.match(service, /ExecStart=.*xuanwu" node/);
  assert.ok(!existsSync(unit(hub)));
  const config = path('.xuanwu/core-node/node.json');
  assert.equal(statSync(config).mode & 0o777, 0o600);
  assert.equal(JSON.parse(read(config)).token, 'xw_test');
  release('v1.1.0');
  assert.match(run([], { BROKEN: 'v1.1.0' }, '', false), /退回/);
  run();
  run(['uninstall']);
  assert.equal(JSON.parse(read(config)).token, 'xw_test');
});
