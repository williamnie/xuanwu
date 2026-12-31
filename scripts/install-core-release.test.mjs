import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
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
  fake('mv', `
    if [ "$FAIL_BACKUP" = yes ] && [ "$2" = "$HOME/.xuanwu/core-release/previous" ]; then
      echo "backup rename failed" >&2
      exit 1
    fi
    exec /bin/mv "$@"`);
  // 只认安装脚本用到的两种写法：查格式、取一项环境变量。
  write(path('plutil.cjs'), `const [, , how, key, , , , , , file] = process.argv;
    if (how === '-lint') process.exit(0);
    const text = require('node:fs').readFileSync(file, 'utf8');
    const got = new RegExp('<key>' + key.split('.')[1] + '</key>\\\\s*<string>([^<]*)</string>').exec(text);
    if (how !== '-extract' || !got) process.exit(1);
    console.log(got[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));`);
  fake('plutil', process.platform === 'darwin' ? 'exec /usr/bin/plutil "$@"' : `exec "${process.execPath}" "$HOME/plutil.cjs" "$@"`);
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
      print-disabled)
        for file in "$HOME"/disabled-*; do
          if [ -f "$file" ]; then echo "\\"$(basename "$file" | cut -c10-)\\" => disabled"; fi
        done ;;
      print|is-active) test -f "$HOME/on-$name" || exit 1; echo 'pid = 123' ;;
      is-enabled) test -f "$HOME/enabled-$name" ;;
      disable|bootout|stop)
        if [ "$1" = disable ]; then
          touch "$HOME/disabled-$name"
          rm -f "$HOME/enabled-$name"
          if [ "$2" != --now ]; then exit 0; fi
        fi
        if [ "$1" = bootout ] && [ "$name" = "$STUCK" ]; then exit 1; fi
        rm -f "$HOME/on-$name"
        if [ "$name" = "$HUB" ]; then rm -f "$HOME/healthy"; fi ;;
      bootstrap|enable|start)
        if [ "$1" = enable ]; then
          case "$ENABLE_FAILURE" in error) exit 1 ;; ignored) exit 0 ;; esac
          rm -f "$HOME/disabled-$name"
          touch "$HOME/enabled-$name"
          if [ "$2" != --now ]; then exit 0; fi
        fi
        if [ "$1" = bootstrap ] && [ -f "$HOME/on-$name" ]; then exit 1; fi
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
  function release(version, hooks = true) {
    const asset = 'xuanwu-core_' + os.toLowerCase() + '_arm64.tar.gz';
    const pkg = path('pkg');
    write(join(pkg, 'xuanwu'), '#!/bin/sh\necho xuanwu ' + version + '\n');
    write(join(pkg, 'xuanwu.release'), version + '\nrevision\nbun-' + os.toLowerCase() + '-arm64\n');
    write(join(pkg, 'install-release.sh'), read(installer));
    write(join(pkg, 'skills/issue-loop/SKILL.md'), version);
    if (hooks) cpSync(new URL('./agent-hooks', import.meta.url).pathname, join(pkg, 'scripts/agent-hooks'), { recursive: true });
    else rmSync(join(pkg, 'scripts'), { recursive: true, force: true });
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
  const node = () => fake('node', `exec "${process.execPath}" "$@"`);
  return { path, app, data, unit, hub, release, run, node };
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

  test(os + ' 局域网地址和上线核对的登记写进服务，升级时不丢，手改过的也留着', t => {
    const { unit, hub, release, run } = machine(t, os);
    const verifiers = JSON.stringify({ shop: { url: 'https://a.example.com/v?x=1&y=100%', environment: 'prod' } });
    const encoded = os === 'Darwin' ? verifiers.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
      : verifiers.replaceAll('"', '\\"').replaceAll('%', '%%');
    run([], { XUANWU_LAN_IP: '192.168.1.20', XUANWU_RELEASE_VERIFIERS: verifiers });
    const first = read(unit(hub));
    assert.ok(first.includes('192.168.1.20') && first.includes(encoded), first);
    writeFileSync(unit(hub), first.replace('192.168.1.20', '192.168.1.30'));
    release('v1.1.0');
    run();
    const second = read(unit(hub));
    assert.ok(second.includes('192.168.1.30') && second.includes(encoded), second);
    release('v1.2.0');
    run([], { XUANWU_LAN_IP: '10.0.0.8' });
    const third = read(unit(hub));
    assert.ok(third.includes('10.0.0.8') && !third.includes('192.168.1.30') && third.includes(encoded), third);
  });

  test(os + ' 换掉 v0.4.x 前要确认，启动失败和主动退回都能开回原服务', t => {
    const { path, unit, hub, run } = machine(t, os);
    const old = (os === 'Darwin' ? ['.core', '.agentic', '.web', '.updater'] : ['-core', '-agentic', '-web', '-updater'])
      .map(suffix => (os === 'Darwin' ? 'com.xiaobei.xuanwu' : 'xuanwu') + suffix);
    for (const name of old) {
      write(unit(name), 'serve --role core');
      write(path('on-' + name), '');
      write(path('enabled-' + name), '');
    }
    const retired = os === 'Darwin' ? 'com.xiaobei.xuanwu' : 'xuanwu';
    write(unit(retired), 'disabled before migration');
    write(path('disabled-' + retired), '');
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

  test(os + ' 备份改名失败时旧备份仍可用，新版没有启动，原程序和服务恢复', t => {
    const { path, app, data, unit, hub, release, run } = machine(t, os);
    run();
    write(data, 'first');
    release('v1.1.0');
    run();
    write(data, 'second');
    const service = read(unit(hub));
    const starts = read(path('starts'));
    release('v1.2.0');
    const output = run([], { FAIL_BACKUP: 'yes' }, '', false);
    assert.match(output, /backup rename failed/);
    const previous = path('.xuanwu/core-release/previous');
    assert.equal(read(join(previous, 'data/xuanwu.db')), 'first');
    assert.match(read(join(previous, 'app/xuanwu.release')), /^v1\.0\.0/);
    assert.equal(read(join(previous, 'service')), service);
    assert.equal(read(data), 'second');
    assert.equal(read(join(app, 'skills/issue-loop/SKILL.md')), 'v1.1.0');
    assert.equal(read(unit(hub)), service);
    assert.equal(read(path('starts')), starts + 'xuanwu v1.1.0\n');
    assert.ok(existsSync(path('healthy')) && existsSync(path('enabled-' + hub)));
    assert.match(output, /已退回/);
  });

  test(os + ' 迁移卸载后重新启用老服务，重装要再次确认，退回按这次的状态', t => {
    const { path, app, unit, hub, run } = machine(t, os);
    const old = os === 'Darwin' ? 'com.xiaobei.xuanwu.core' : 'xuanwu-core';
    const web = os === 'Darwin' ? 'com.xiaobei.xuanwu.web' : 'xuanwu-web';
    for (const name of [old, web]) {
      write(unit(name), 'serve --role core');
      write(path('on-' + name), '');
      write(path('enabled-' + name), '');
    }
    run(['--yes']);
    run(['uninstall']);
    assert.ok(existsSync(path('.xuanwu/core-release/old-services')));
    rmSync(path('disabled-' + old));
    write(path('enabled-' + old), '');
    write(path('on-' + old), '');
    assert.match(run([], {}, 'n\n', false), /没有确认/);
    assert.ok(!existsSync(app) && existsSync(path('on-' + old)));
    run([], {}, 'y\n');
    assert.ok(existsSync(path('on-' + hub)) && !existsSync(path('on-' + old)));
    assert.ok(!existsSync(path('enabled-' + old)));
    run(['restore-old']);
    assert.ok(existsSync(path('on-' + old)) && !existsSync(path('on-' + hub)));
    assert.ok(!existsSync(path('on-' + web)) && !existsSync(path('enabled-' + web)));
  });
}

for (const failure of ['', 'error', 'ignored']) {
  test('Mac 服务没停下来时恢复并核对原自启状态 ' + failure, t => {
    const { path, app, data, unit, hub, release, run } = machine(t, 'Darwin');
    run();
    write(data, 'original');
    const service = read(unit(hub));
    release('v1.1.0');
    const output = run([], { STUCK: hub, ENABLE_FAILURE: failure }, '', false);
    assert.equal(read(data), 'original');
    assert.match(read(join(app, 'xuanwu.release')), /^v1\.0\.0/);
    assert.equal(read(unit(hub)), service);
    assert.equal(read(path('starts')), 'xuanwu v1.0.0\n');
    assert.ok(existsSync(path('healthy')) && existsSync(path('on-' + hub)));
    if (failure) {
      assert.doesNotMatch(output, /已退回/);
      assert.match(output, /自启.*(失败|未恢复|没有恢复)/);
    } else {
      assert.ok(!existsSync(path('disabled-' + hub)));
      assert.ok(existsSync(path('enabled-' + hub)));
      assert.match(output, /已退回/);
    }
  });
}

for (const os of ['Darwin', 'Linux']) test(os + ' 只装干活端，配对不进服务文件，升级不能把上一次的连接日志当成功', t => {
  const { path, unit, hub, run, release } = machine(t, os);
  const pair = 'xuanwu://pair?hub=http://192.168.1.2:3572&token=xw_test';
  run(['node'], {}, '', false);
  const output = run(['node'], { XUANWU_PAIR: pair });
  const service = read(unit('xuanwu-core-node'));
  assert.doesNotMatch(output + service, /xw_test/);
  if (os === 'Darwin') {
    assert.match(service, /<string>node<\/string>/);
    assert.match(service, /<key>ProcessType<\/key>\s*<string>Interactive<\/string>/);
  } else assert.match(service, /ExecStart=.*xuanwu" node/);
  assert.ok(!existsSync(unit(hub)));
  const config = path('.xuanwu/core-node/node.json');
  assert.equal(statSync(config).mode & 0o777, 0o600);
  assert.equal(JSON.parse(read(config)).token, 'xw_test');
  release('v1.1.0');
  assert.match(run([], { BROKEN: 'v1.1.0' }, '', false), /退回/);
  assert.ok(existsSync(path('on-xuanwu-core-node')));
  assert.equal(JSON.parse(read(config)).token, 'xw_test');
  run();
  run(['uninstall']);
  assert.ok(!existsSync(unit('xuanwu-core-node')) && !existsSync(path('on-xuanwu-core-node')));
  assert.equal(JSON.parse(read(config)).token, 'xw_test');
});

for (const os of ['Darwin', 'Linux']) for (const role of ['hub', 'node']) test(os + ' ' + role + ' 装好后登记本机会话，升级不重复，没 Node 或登记失败也不影响安装', t => {
  const { path, unit, hub, release, run, node } = machine(t, os);
  const settings = path('.codex/hooks.json'), hook = path('.xuanwu/agent-hooks/session-hook.mjs');
  const pair = { XUANWU_PAIR: 'xuanwu://pair?hub=http://192.168.1.2:3572&token=xw_test' };
  const install = (extra = {}) => run([role], role === 'node' ? { ...pair, ...extra } : extra);
  const mine = { type: 'command', command: 'echo mine' };
  write(settings, JSON.stringify({ hooks: { Stop: [{ hooks: [mine] }] } }));
  // 系统自带 Node 的机器上测不出没装的情形，这里让它跑不起来。
  write(path('tools/node'), '#!/bin/sh\necho broken node >&2\nexit 1\n');
  assert.match(install(), /会话/);
  assert.ok(existsSync(unit(role === 'hub' ? hub : 'xuanwu-core-node')) && !existsSync(hook));

  node();
  assert.match(install(), /会话记录的 hook/);
  const first = read(settings);
  assert.ok(existsSync(hook));
  assert.deepEqual(JSON.parse(first).hooks.Stop[0].hooks, [mine]);
  assert.equal(first.match(/xuanwu-session-hook/g).length, 2);
  assert.doesNotMatch(first, /PreToolUse|PostToolUse/);
  release('v1.1.0');
  install();
  assert.equal(read(settings), first);

  // 配置写坏了只提醒，原文件不动。
  write(settings, '{broken');
  release('v1.2.0');
  assert.match(install(), /会话/);
  assert.equal(read(settings), '{broken');
  assert.match(read(path('.xuanwu/core-release/app/xuanwu.release')), /^v1\.2\.0/);
  // 旧包里没有这一份，照样能装。
  release('v1.3.0', false);
  install();
});

for (const os of ['Darwin', 'Linux']) for (const action of ['uninstall', 'restore-old']) test(os + ' ' + action + ' 把会话钩子还原成安装前的样子，不碰记录和主人的设置', t => {
  const { path, app, unit, run, release, node } = machine(t, os);
  node();
  const old = os === 'Darwin' ? 'com.xiaobei.xuanwu.core' : 'xuanwu-core', hook = path('.xuanwu/agent-hooks/session-hook.mjs');
  const settings = path('.codex/hooks.json');
  const legacy = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: `'${process.execPath}' '${hook}' codex # xuanwu-session-hook`, timeout: 5 }] }] } }, null, 2) + '\n';
  write(unit(old), 'serve --role core');
  write(path('on-' + old), '');
  write(path('enabled-' + old), '');
  write(settings, legacy);
  write(hook, '// 老玄武的上报脚本');
  run(['--yes']);
  assert.notEqual(read(hook), '// 老玄武的上报脚本');
  assert.notEqual(read(settings), legacy);
  release('v1.1.0');
  run();
  write(path('.xuanwu/agent-hooks/state-codex-s1.json'), '{}');
  run([action]);
  assert.ok(!existsSync(app));
  assert.equal(read(hook), '// 老玄武的上报脚本');
  assert.equal(read(settings), legacy);
  assert.equal(read(path('.xuanwu/agent-hooks/state-codex-s1.json')), '{}');
});

test('卸载时还原不了会话钩子，照样卸完，说清怎么再试', t => {
  const { path, app, run, node } = machine(t, 'Linux');
  node();
  mkdirSync(path('.codex'));
  run();
  const good = read(path('.codex/hooks.json'));
  write(path('.codex/hooks.json'), '{broken');
  assert.match(run(['uninstall']), /session-hooks\/release\.mjs/);
  assert.ok(!existsSync(app));
  write(path('.codex/hooks.json'), good);
  execFileSync(process.execPath, [path('.xuanwu/core-release/session-hooks/release.mjs'), 'remove', path('.xuanwu/core-release/session-hooks')], { env: { HOME: path('') } });
  assert.ok(!existsSync(path('.codex/hooks.json')));
});

test('启动失败退回时不登记会话', t => {
  const { path, run, node } = machine(t, 'Linux');
  node();
  mkdirSync(path('.codex'));
  run([], { BROKEN: 'v1.0.0' }, '', false);
  assert.ok(!existsSync(path('.codex/hooks.json')) && !existsSync(path('.xuanwu/agent-hooks')));
});

test('没有 Node 时说明看不到会话，安装照常完成', t => {
  const { path, run } = machine(t, 'Linux');
  // 只留安装要用的系统命令，不管这台机器自己装没装 Node。
  for (const name of ['awk', 'basename', 'bash', 'cat', 'cp', 'cut', 'date', 'dirname', 'grep', 'head', 'id', 'mkdir', 'mktemp', 'mv', 'rm', 'rmdir', 'sed', 'sha256sum', 'shasum', 'sh', 'sort', 'stat', 'tail', 'tar', 'gzip', 'touch', 'tr', 'chmod', 'ln', 'ls', 'readlink', 'find', 'cmp', 'wc', 'env', 'tee', 'uniq', 'hostname']) {
    const real = ['/usr/bin/', '/bin/'].map(dir => dir + name).find(existsSync);
    if (real && !existsSync(path('tools/' + name))) symlinkSync(real, path('tools/' + name));
  }
  assert.match(run([], { PATH: path('tools') }), /没有 node/);
  assert.ok(existsSync(path('healthy')));
});
