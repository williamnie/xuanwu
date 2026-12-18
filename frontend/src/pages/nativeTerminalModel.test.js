import assert from 'node:assert/strict';
import test from 'node:test';
import { herdrDiagnostics, herdrResumeNote, herdrUnavailableNotice, isHerdrRuntime, nativeTerminalRows, remoteNativeTerminalNotice, sessionNativeTerminal } from './nativeTerminalModel.js';
import { remoteCodeAgentGroups } from './remoteNodesModel.js';

const runtime = {
  mode: 'herdr', ready: true, version: '0.9.5', auth_configured: true,
  native_terminal: { mode: 'herdr', persistent: true, sessions: [
    { session_id: 's-1', pane_id: 'w1:p1', cwd: '/Users/me/code/xuanwu', busy: true, adopted: true },
    { session_id: 's-2', pane_id: 'w2:p1', cwd: '/repo', busy: false, adopted: false },
  ] },
};

test('local herdr diagnostics show version, login, restart reattachment and terminal count', () => {
  assert.equal(isHerdrRuntime(runtime), true);
  assert.equal(isHerdrRuntime({ mode: 'sdk' }), false);
  assert.deepEqual(Object.fromEntries(herdrDiagnostics(runtime).map(([k, v]) => [k, v])), {
    模式: 'herdr 原生终端', herdr: '0.9.5', 登录: '本地 CLI 已登录', 重启接回: '已启用', 终端: '2 个',
  });
  // 未安装 / 未登录时这两项用警告色，而不是与其他事实同样的中性灰。
  const missing = herdrDiagnostics({ mode: 'herdr', ready: false, native_terminal: { persistent: true, sessions: [] } });
  assert.deepEqual(missing.filter(([, , tone]) => tone === 'warn').map(([k, v]) => [k, v]), [['herdr', '未检测到'], ['登录', '未确认']]);
});

test('terminal rows expose pane, compact directory and adopted state', () => {
  assert.deepEqual(nativeTerminalRows(runtime.native_terminal.sessions).map(row => [row.pane, row.directory, row.state]), [
    ['w1:p1', '…/code/xuanwu', '运行中 · 重启后接回'],
    ['w2:p1', 'repo', '空闲'],
  ]);
  assert.deepEqual(nativeTerminalRows([{ pane_id: 'x' }]), []);
});

test('remote notices make offline, outdated and failing nodes explicit', () => {
  assert.deepEqual(remoteNativeTerminalNotice({ online: false }).tone, 'warn');
  assert.match(remoteNativeTerminalNotice({ online: true, unsupported: ['claude'], terminals: [] }).text, /升级/);
  assert.match(remoteNativeTerminalNotice({ online: true, unsupported: [], errors: [{ error: 'timed out' }], terminals: [] }).text, /timed out/);
  assert.equal(remoteNativeTerminalNotice({ online: true, unsupported: [], errors: [], terminals: [] }).tone, 'empty');
  assert.equal(remoteNativeTerminalNotice({ online: true, unsupported: [], errors: [], terminals: [{}] }), null);
});

test('unavailable herdr shows the specific cause once, followed by fixed steps', () => {
  const notice = herdrUnavailableNotice('未检测到 herdr，请将其加入玄武服务的 PATH。 herdr 原生终端模式需要在执行节点安装 herdr 0.9.5+（https://herdr.dev/docs/install/）');
  assert.equal(notice.cause, '未检测到 herdr，请将其加入玄武服务的 PATH。');
  assert.equal(notice.steps.length, 3);
  assert.match(notice.steps[0], /安装 herdr 0\.9\.5/);
  assert.match(herdrUnavailableNotice('未检测到 herdr', { installable: true }).steps[0], /点下面的「安装 herdr」/);
  assert.equal(herdrUnavailableNotice(''), null);
});

test('session header and resume note never suggest a parallel resume of a live herdr pane', () => {
  const live = { provider: 'claude', native_terminal: { mode: 'herdr', pane_id: 'w1:p1', adopted: true } };
  assert.deepEqual(sessionNativeTerminal(live), { pane: 'w1:p1', adopted: true, live: true, hint: sessionNativeTerminal(live).hint });
  assert.equal(sessionNativeTerminal({ provider: 'claude' }), null);
  assert.equal(sessionNativeTerminal({ native_terminal: { mode: 'herdr' } }).live, false);
  assert.match(herdrResumeNote(live), /w1:p1/);
  assert.match(herdrResumeNote(live), /不要另起 resume/);
  assert.equal(herdrResumeNote({ provider: 'claude' }), '');
});

test('remote node groups carry herdr mode and the not-ready reason from the node', () => {
  const [group] = remoteCodeAgentGroups([{ id: 'n1', name: 'mac', online: true, info: { providers: [
    { id: 'claude', ready: false, mode: 'herdr', capabilities: ['issue_execution'], reason: 'herdr 服务未启动' },
  ] } }]);
  assert.equal(group.online, true);
  assert.deepEqual([group.agents[0].mode, group.agents[0].reason, group.agents[0].detail], ['herdr', 'herdr 服务未启动', 'herdr 原生终端']);
});
