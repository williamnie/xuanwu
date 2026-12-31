// 从空目录启动解包后的中枢和节点。不给凭据、开发工具或源码路径，也不调用模型。
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const archive = resolve(process.argv[2]);
const temp = mkdtempSync(join(tmpdir(), 'xuanwu smoke-'));
const pkg = join(temp, 'package');
const binary = join(pkg, 'xuanwu');
const children = [];

function options(name) {
  const home = join(temp, name);
  mkdirSync(home);
  return { cwd: home, env: { HOME: home, PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' } };
}

function start(executable, args, options) {
  const child = spawn(executable, args, { ...options, stdio: ['ignore', 'pipe', 'inherit'] });
  children.push(child);
  child.output = '';
  child.stdout.on('data', chunk => { child.output += chunk; });
  return child;
}

async function until(label, read) {
  for (let i = 0; i < 200; i++) {
    for (const child of children) assert.equal(child.exitCode, null, label);
    const value = await read();
    if (value) return value;
    await delay(100);
  }
  throw new Error(label);
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode) return;
  const timer = setTimeout(() => child.kill('SIGKILL'), 10000);
  try {
    await new Promise(done => { child.once('exit', done); child.kill(); });
  } finally { clearTimeout(timer); }
}

try {
  mkdirSync(pkg);
  execFileSync('tar', ['-xzf', archive, '-C', pkg]);
  for (const name of ['web', 'src', 'node_modules']) assert.ok(!existsSync(join(pkg, name)), name);
  for (const name of ['manifest.json', 'run.ts']) assert.ok(existsSync(join(pkg, 'xuanwu.source-plugins/dingtalk', name)), name);
  const hub = options('hub');
  mkdirSync(join(hub.cwd, '.codex'));
  execFileSync(process.execPath, [join(pkg, 'scripts/agent-hooks/install.mjs'), '--local'], hub);
  assert.ok(existsSync(join(hub.cwd, '.xuanwu/agent-hooks/session-hook.mjs')) && existsSync(join(hub.cwd, '.codex/hooks.json')));
  // 和来源插件宿主一样，借打进程序里的 Bun 跑脚本。只给它一个假的 dws。
  writeFileSync(join(hub.cwd, 'dws'), `#!/bin/sh
echo '{"authenticated":true}'
`, { mode: 0o700 });
  const auth = execFileSync(binary, ['auth.ts', 'check'], {
    cwd: join(pkg, 'xuanwu.source-plugins/dingtalk'), encoding: 'utf8', timeout: 10000,
    env: { ...hub.env, PATH: hub.cwd, BUN_BE_BUN: '1' },
  });
  assert.match(auth, /已登录/);
  if (process.env.XUANWU_LAN_IP) hub.env.XUANWU_LAN_IP = process.env.XUANWU_LAN_IP;
  const service = start(binary, ['hub', '--port', '0', '--door', '0'], hub);
  const url = await until('中枢没有启动', () => service.output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]);
  let cookie = '';
  const request = (path, body) => fetch(new URL(path, url), {
    method: body ? 'POST' : 'GET', headers: { origin: url, cookie, 'content-type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
  });
  assert.deepEqual(await (await request('/api/alive')).json(), { ok: true });
  const html = await (await request('/')).text();
  assert.match(html, /<title>玄武<\/title>/);
  for (const [tag, type] of [['script', 'javascript'], ['link', 'css']]) {
    const files = [...html.matchAll(new RegExp('<' + tag + '[^>]+(?:src|href)="([^"]+)"', 'g'))];
    assert.ok(files.length, tag);
    for (const [, file] of files) {
      assert.equal(new URL(file, url).origin, url);
      const response = await request(file);
      assert.ok(response.ok && response.headers.get('content-type')?.includes(type), file);
      assert.ok((await response.text()).length > 0);
    }
  }
  const locked = await request('/api/state');
  assert.equal(locked.status, 401);
  assert.match((await locked.json()).command, /xuanwu' code$/);
  const code = () => execFileSync(binary, ['code'], { ...hub, encoding: 'utf8', timeout: 10000 }).split('\n')[0];
  const entered = await request('/api/enter', { code: code() });
  assert.equal(entered.status, 200);
  cookie = entered.headers.get('set-cookie').split(';')[0];
  const state = async () => (await request('/api/state')).json();
  const first = await state();
  assert.ok(first.plugins.some(plugin => plugin.id === 'issues' && plugin.on));
  assert.ok(first.skills.some(skill => skill.name === 'issue-loop' && skill.files.includes('references/planning.md')));
  const paired = await request('/api/pair', { name: '打包验收', kind: 'node', code: code() });
  if (!paired.ok) throw new Error((await paired.json()).error || '配对失败');
  const { uri, packaged } = await paired.json();
  assert.equal(packaged, true);
  const worker = options('worker');
  const workerPkg = join(temp, 'node-package');
  mkdirSync(workerPkg);
  execFileSync('tar', ['-xzf', archive, '-C', workerPkg]);
  const hubAddress = new URL(new URL(uri).searchParams.get('hub'));
  assert.ok(Object.values(networkInterfaces()).flat().some(ip =>
    ip.family === 'IPv4' && !ip.internal && ip.address === hubAddress.hostname), '配对地址必须是中枢的局域网地址');
  worker.env.XUANWU_PAIR = uri;
  start(join(workerPkg, 'xuanwu'), ['node'], worker);
  await until('节点没有连上', async () => (await state()).devices.some(d => d.kind === 'node' && d.online && !d.waiting));
  await until('节点没有记住连接', () => existsSync(join(worker.cwd, '.xuanwu/core-node/node.json')));
  await until('没有完成首次备份', async () => {
    const { backup } = await state();
    assert.ok(!backup.error, backup.error);
    return backup.last;
  });
  console.log('中枢、网页、插件技能、节点配对和首次备份通过');
} finally {
  for (const child of children.reverse()) await stop(child);
  rmSync(temp, { recursive: true, force: true });
}
