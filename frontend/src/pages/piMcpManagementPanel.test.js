import { readLocalizedSource as readFileSync } from '../../test-support/localizedSource.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mcpServerLifecycleStates } from '../utils/mcpLifecycle.js';

const panelSource = readFileSync(new URL('./PiMcpManagementPanel.jsx', import.meta.url), 'utf8');
const settingsSectionsSource = readFileSync(new URL('./AssistantSettingsSections.jsx', import.meta.url), 'utf8');
const connectorsSource = readFileSync(new URL('../api/connectors.js', import.meta.url), 'utf8');
const accessSource = readFileSync(new URL('./PiMcpServerAccess.jsx', import.meta.url), 'utf8');
const accessActionsSource = readFileSync(new URL('./piMcpServerAccessActions.js', import.meta.url), 'utf8');
const manualFormSource = readFileSync(new URL('./PiMcpManualServerForm.jsx', import.meta.url), 'utf8');

test('Advanced skills & tools exposes MCP discovery and enablement management without secret echo', () => {
  assert.match(settingsSectionsSource, /skills: <><SkillsRuntimePanel \/><PiMcpManagementPanel embedded \/><\/>/);
  assert.match(panelSource, /Detected MCP servers/);
  assert.match(panelSource, /Manual MCP servers/);
  assert.match(panelSource, /Capabilities/);
  assert.match(panelSource, /发现不等于启用/);
  assert.match(panelSource, /仅高危操作询问/);
  assert.match(panelSource, /每次写入都询问/);
  assert.match(panelSource, /只读，禁止写入/);
  assert.match(panelSource, /持续授权/);
  assert.match(panelSource, /connectorsApi\.scanPiMcpDiscovery/);
  assert.match(panelSource, /connectorsApi\.introspectPiMcpServer/);
  assert.match(panelSource, /\[redacted\]/);
  assert.doesNotMatch(panelSource, /window\.alert|window\.confirm/);
  assert.match(connectorsSource, /scanPiMcpDiscovery:/);
  assert.match(connectorsSource, /\/api\/pi\/mcp\/discovery\/scan/);
  assert.match(connectorsSource, /patchPiMcpCapability:/);
  assert.match(connectorsSource, /revokePiMcpApprovalGrant:/);
});

test('remote MCP servers get transport fields, OAuth sign-in, and a secrets form that never echoes values', () => {
  assert.match(manualFormSource, /HTTP（自动回退 SSE）/);
  assert.match(manualFormSource, /Add remote server/);
  assert.match(accessSource, /授权登录/);
  assert.match(accessSource, /完成授权/);
  assert.match(accessSource, /断开授权/);
  assert.match(accessSource, /type="password"/);
  assert.match(accessSource, /\[redacted\]/);
  assert.match(accessActionsSource, /window\.location\.origin/);
  assert.match(panelSource, /玄武安装的 MCP servers/);
  assert.match(panelSource, /所有对话/);
  for (const name of ['startPiMcpOAuth', 'completePiMcpOAuth', 'disconnectPiMcpOAuth']) assert.match(connectorsSource, new RegExp(`${name}:`));
});

test('MCP lifecycle labels distinguish discovered, enabled, ready, degraded, and disabled', () => {
  assert.deepEqual(mcpServerLifecycleStates({
    enabled: false, readiness: 'not_introspected', status: 'discovered'
  }), ['discovered', 'disabled']);
  assert.deepEqual(mcpServerLifecycleStates({
    enabled: true, readiness: 'ready', status: 'available'
  }), ['enabled', 'ready']);
  assert.deepEqual(mcpServerLifecycleStates({
    enabled: true, readiness: 'failed', status: 'failed'
  }), ['enabled', 'degraded']);
});
