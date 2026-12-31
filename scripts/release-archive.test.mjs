import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const helper = new URL('./release-archive.sh', import.meta.url).pathname;
const version = 'v1.0.0', revision = 'a'.repeat(40);

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'release check-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pkg = join(dir, 'pkg'), archive = join(dir, 'xuanwu.tar.gz');
  const binary = join(pkg, 'xuanwu');
  mkdirSync(join(pkg, 'skills/issue-loop'), { recursive: true });
  writeFileSync(join(pkg, 'skills/issue-loop/SKILL.md'), 'marker');
  const run = (...args) => spawnSync('bash', ['-c', 'set -euo pipefail; source "$1"; shift; "$@"', '_', helper, ...args],
    { encoding: 'utf8', env: { ...process.env, WORK_DIR: dir } });
  const pack = (v, rev, target) => {
    if (target) writeFileSync(join(pkg, 'xuanwu.release'), [v, rev, target, ''].join('\n'));
    execFileSync('tar', ['-czf', archive, '-C', pkg, '.']);
  };
  const check = target => run('archive_matches', archive, version, revision, target);
  const sign = () => {
    const result = run('sign_macos_binary', binary);
    assert.equal(result.status, 0, result.stderr);
  };
  return { binary, pack, check, sign };
}

test('续打只认同版本、同提交、同目标的归档，技能文件不作凭证', t => {
  const { binary, pack, check, sign } = fixture(t);
  const target = 'bun-' + process.platform + '-' + process.arch;
  if (process.platform === 'darwin') {
    execFileSync('cc', ['-x', 'c', '-', '-o', binary], { input: 'int main(void) { return 0; }' });
    sign();
  } else cpSync('/usr/bin/true', binary);
  pack();
  assert.notEqual(check(target).status, 0);
  for (const args of [['v1.0.1', revision, target], [version, 'b'.repeat(40), target], [version, revision, 'different']]) {
    pack(...args);
    assert.notEqual(check(target).status, 0);
  }
  pack(version, revision, target);
  const result = check(target);
  assert.equal(result.status, 0, result.stderr);
});

test('Intel Mac 归档里的程序必须能通过系统临时验签，移除签名后不能复用', { skip: process.platform !== 'darwin' }, t => {
  const { binary, pack, check, sign } = fixture(t);
  execFileSync('cc', ['-arch', 'x86_64', '-x', 'c', '-', '-o', binary], { input: 'int main(void) { return 0; }' });
  const target = 'bun-darwin-x64';
  sign();
  pack(version, revision, 'bun-darwin-arm64');
  assert.notEqual(check('bun-darwin-arm64').status, 0, '归档标了 ARM，实际程序是 Intel');
  pack(version, revision, target);
  const signed = check(target);
  assert.equal(signed.status, 0, signed.stderr);
  execFileSync('/usr/bin/codesign', ['--remove-signature', binary]);
  assert.equal(check(target).status, 0, '要验归档，不能验工作目录');
  pack(version, revision, target);
  assert.notEqual(check(target).status, 0);
});

test('发布包带上会话记录的钩子，离开源码目录也装得上', t => {
  const dir = mkdtempSync(join(tmpdir(), 'release hooks-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pkg = join(dir, 'pkg'), home = join(dir, 'home'), root = join(import.meta.dirname, '..');
  mkdirSync(join(home, '.codex'), { recursive: true });
  mkdirSync(pkg);
  const staged = spawnSync('bash', ['-c', 'set -euo pipefail; source "$1"; stage_agent_hooks "$2" "$3"', '_', helper, root, pkg], { encoding: 'utf8' });
  assert.equal(staged.status, 0, staged.stderr);
  assert.ok(!existsSync(join(pkg, 'scripts/agent-hooks/record-hook.test.mjs')));
  const out = execFileSync(process.execPath, [join(pkg, 'scripts/agent-hooks/install.mjs'), '--local'], { cwd: dir, encoding: 'utf8', env: { HOME: home, PATH: '/usr/bin:/bin' } });
  assert.match(out, /codex/);
  assert.equal(readFileSync(join(home, '.xuanwu/agent-hooks/session-hook.mjs'), 'utf8'), readFileSync(join(root, 'scripts/agent-hooks/record-hook.mjs'), 'utf8'));
  assert.match(readFileSync(join(root, 'scripts/package-release.sh'), 'utf8'), /^\s+stage_agent_hooks "\$ROOT_DIR" "\$pkg_dir"$/m);
});
