import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('./CodeAgentsPanel.jsx', import.meta.url), 'utf8');

test('Qoder Code Agent card exposes runtime, authentication, and version diagnostics', () => {
  assert.match(source, /qoder:\s*'Qoder Agent SDK \/ qodercli 执行器'/);
  assert.match(source, /<QoderDiagnostics runtime=\{agent\.runtime\}/);
  for (const label of ['CLI', 'SDK', '认证', '协议']) assert.match(source, new RegExp(`\\['${label}'`));
  assert.match(source, /auth_configured/);
  assert.match(source, /cli_version/);
  assert.match(source, /protocol_version/);
});

test('Code Agents panel lists remote node tools read-only beside the hub tools', () => {
  assert.match(source, /nodesApi\.listNodes\(\)/);
  assert.match(source, /remoteCodeAgentGroups\(nodes\.items, state\.agents\)/);
  assert.match(source, /<RemoteNodeAgents group=\{group\}/);
  const remote = source.slice(source.indexOf('function RemoteNodeAgents'), source.indexOf('function CodeAgentRow'));
  assert.doesNotMatch(remote, /onToggle|<button/);
});

test('Claude herdr mode shows local terminals and live remote node terminals', () => {
  assert.match(source, /agent\.id === 'claude' && agent\.enabled && isHerdrRuntime\(agent\.runtime\) \? <LocalHerdrDetails runtime=\{agent\.runtime\} \/>/);
  assert.match(source, /agent\.mode === 'herdr' \? <RemoteHerdrDetails nodeId=\{group\.id\} online=\{group\.online\} \/>/);
  assert.match(source, /agent\.reason \? <small>\{agent\.reason\}<\/small>/);
});

test('herdr session header shows the pane and suppresses exported resume commands', () => {
  const header = readFileSync(new URL('./sessions/SessionTranscriptHeader.jsx', import.meta.url), 'utf8');
  assert.match(header, /const note = herdrResumeNote\(session\);/);
  assert.match(header, /Terminal: herdr/);
});

test('Claude row offers the run-mode selector that persists herdr for the next start', () => {
  assert.match(source, /agent\.id === 'claude' \? <ClaudeModeSelector busy=\{busy \|\| !agent\.enabled\} onSaved=\{onRunnerSettings\} settings=\{runnerSettings\} \/>/);
  const selector = readFileSync(new URL('./ClaudeModeSelector.jsx', import.meta.url), 'utf8');
  assert.match(selector, /claudeModeUpdatePayload\(mode\)/);
  assert.match(selector, /<RestartAction \/>/);
});
