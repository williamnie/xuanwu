import assert from 'node:assert/strict';
import test from 'node:test';
import { herdrDiagnostics, herdrResumeNote, isHerdrRuntime, nativeTerminalRows, remoteNativeTerminalNotice, sessionNativeTerminal } from './nativeTerminalModel.js';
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
  assert.deepEqual(Object.fromEntries(herdrDiagnostics(runtime)), {
    模式: 'herdr 原生终端', herdr: '0.9.5', 登录: '本地 CLI 已登录', 重启接回: '已启用', 终端: '2 个',
  });
});

test('terminal rows expose pane, compact directory and adopted state', () => {
  assert.deepEqual(nativeTerminalRows(runtime.native_terminal.sessions).map(row => [row.pane, row.directory, row.state]), [
    ['w1:p1', '…/code/xuanwu', '运行中 · 重启后接回'],
    ['w2:p1', 'repo', '空闲'],
  ]);
  assert.deepEqual(nativeTerminalRows([{ pane_id: 'x' }]), []);
});

test('remote notices make offline, outdated and failing nodes explicit', () => {
  assert.match(remoteNativeTerminalNotice({ online: false }), /离线/);
  assert.match(remoteNativeTerminalNotice({ online: true, unsupported: ['claude'], terminals: [] }), /升级/);
  assert.match(remoteNativeTerminalNotice({ online: true, unsupported: [], errors: [{ error: 'timed out' }], terminals: [] }), /timed out/);
  assert.match(remoteNativeTerminalNotice({ online: true, unsupported: [], errors: [], terminals: [] }), /没有/);
  assert.equal(remoteNativeTerminalNotice({ online: true, unsupported: [], errors: [], terminals: [{}] }), '');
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
