import assert from 'node:assert/strict';
import { readLocalizedSource as readFileSync } from '../../test-support/localizedSource.js';
import test from 'node:test';

const source = readFileSync(new URL('./CodeAgentsPanel.jsx', import.meta.url), 'utf8');
const diagnostics = readFileSync(new URL('./CodeAgentDiagnostics.jsx', import.meta.url), 'utf8');

test('Qoder Code Agent card exposes runtime, authentication, and version diagnostics', () => {
  assert.match(source, /qoder:\s*'Qoder Agent SDK \/ qodercli 执行器'/);
  assert.match(source, /<QoderDiagnostics runtime=\{agent\.runtime\}/);
  const qoder = diagnostics.slice(diagnostics.indexOf('function QoderDiagnostics'), diagnostics.indexOf('function AntigravityDiagnostics'));
  for (const label of ['CLI', 'SDK', '认证', '协议']) assert.match(qoder, new RegExp(`\\['${label}'`));
  assert.match(qoder, /auth_configured/);
  assert.match(qoder, /cli_version/);
  assert.match(qoder, /protocol_version/);
});

test('Antigravity Code Agent card shows CLI, ACP protocol, login and data directory', () => {
  assert.match(source, /antigravity:\s*'Antigravity CLI（agy acp）执行器'/);
  assert.match(source, /<AntigravityDiagnostics runtime=\{agent\.runtime\}/);
  const agy = diagnostics.slice(diagnostics.indexOf('function AntigravityDiagnostics'));
  for (const label of ['CLI', '协议', '认证', '数据目录', '权限']) assert.match(agy, new RegExp(`\\['${label}'`));
  assert.match(agy, /acp_version/);
  assert.match(agy, /app_data_dir/);
  assert.match(agy, /data_mode === 'shared'/);
  assert.match(agy, /仅无人值守/);
});

test('Code Agents panel lists remote node tools read-only beside the hub tools', () => {
  assert.match(source, /nodesApi\.listNodes\(\{ fresh: discover \}\)/);
  assert.match(source, /remoteCodeAgentGroups\(nodes\.items, state\.agents\)/);
  assert.match(source, /<RemoteNodeAgents group=\{group\}/);
  const remote = source.slice(source.indexOf('function RemoteNodeAgents'), source.indexOf('function CodeAgentRow'));
  assert.doesNotMatch(remote, /onToggle|<button/);
});

test('Claude herdr mode shows local terminals and live remote node terminals', () => {
  assert.match(source, /agent\.id === 'claude' && agent\.enabled && isHerdrRuntime\(agent\.runtime\) \? <LocalHerdrDetails onChanged=\{onHerdrInstalled\} runtime=\{agent\.runtime\} \/>/);
  assert.match(source, /agent\.id === 'claude' \? <RemoteClaudeControls mode=\{agent\.mode\}/);
  // herdr 未就绪原因由醒目提示展示，普通小字不再重复。
  assert.match(source, /agent\.reason && !\(agent\.id === 'claude' && agent\.mode === 'herdr'\) \? <small>\{agent\.reason\}<\/small>/);
  assert.match(source, /reason=\{agent\.reason\}/);
});

test('herdr session header shows the pane and suppresses exported resume commands', () => {
  const header = readFileSync(new URL('./sessions/SessionTranscriptHeader.jsx', import.meta.url), 'utf8');
  assert.match(header, /const note = herdrResumeNote\(session\);/);
  assert.match(header, /Terminal: herdr/);
});

test('Claude run mode is switched from the page for the hub and for each node, without restarts', () => {
  assert.match(source, /<ClaudeModeSelector busy=\{busy \|\| !agent\.enabled\} currentMode=\{agent\.runtime\?\.mode\} onSaved=\{onAgents\} save=\{systemApi\.setClaudeMode\} \/>/);
  const details = readFileSync(new URL('./NativeTerminalDetails.jsx', import.meta.url), 'utf8');
  assert.match(details, /save=\{next => nodesApi\.setClaudeMode\(nodeId, next\)\}/);
  const selector = readFileSync(new URL('./ClaudeModeSelector.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(selector, /RestartAction|XUANWU_CLAUDE_MODE/);
});
