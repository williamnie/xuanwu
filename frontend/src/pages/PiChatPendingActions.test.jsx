import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { PendingActionCard } from './PiChatPendingActions.jsx';
import { isPendingActionEvent, pendingActionViews } from './piChatPendingActions.js';

const now = Date.parse('2026-11-17T10:00:00Z');
const shell = {
  id: 'act-1', status: 'pending', action_type: 'host.shell_exec', rationale: '装依赖\n命令：brew install jq',
  payload_json: JSON.stringify({ command: 'brew install jq', cwd: '/Users/me', reason: '装 jq 处理 JSON', always_allow_program: 'brew', lease_expires_at: '2026-11-17T10:20:00Z' }),
};

test('pending views keep live actions and drop expired, decided or malformed rows', () => {
  const expired = { ...shell, id: 'act-2', payload_json: JSON.stringify({ reason: 'old', lease_expires_at: '2026-11-17T09:00:00Z' }) };
  const done = { ...shell, id: 'act-3', status: 'completed' };
  const mcp = { id: 'act-4', status: 'pending', action_type: 'mcp.tool.call', rationale: '写表格\n更多', payload_json: 'not json' };
  const views = pendingActionViews([shell, expired, done, mcp, null], now);
  expect(views.map(view => view.id)).toEqual(['act-1', 'act-4']);
  expect(views[0]).toEqual({ id: 'act-1', kind: 'HOST SHELL · 等你批准', title: '装 jq 处理 JSON', command: 'brew install jq', cwd: '/Users/me', program: 'brew' });
  expect(views[1]).toMatchObject({ kind: 'MCP · 等你批准', title: '写表格', command: '', program: '' });
});

test('card reuses request card with secondary-only actions and always-allow for the program', () => {
  const [view] = pendingActionViews([shell], now);
  const html = renderToStaticMarkup(<PendingActionCard action={view} />);
  for (const text of ['ds-request-card', '装 jq 处理 JSON', 'brew install jq', '/Users/me', '拒绝', '以后都允许 <span class="pi-chat-pending-action-program">brew</span>', '批准一次']) expect(html).toContain(text);
  expect(html).not.toContain('btn-primary');
  const plain = renderToStaticMarkup(<PendingActionCard action={{ ...view, program: '' }} />);
  expect(plain).not.toContain('以后都允许');
});

test('MCP tool calls offer always-allow per tool and install cards show what will run', () => {
  const call = { id: 'act-5', status: 'pending', action_type: 'mcp.tool.call', rationale: '删除 issue',
    payload_json: JSON.stringify({ always_allow_program: 'GitHub / delete_issue' }) };
  const install = { id: 'act-6', status: 'pending', action_type: 'mcp.server.install', rationale: '安装 MCP「GitHub」',
    payload_json: JSON.stringify({ command_preview: 'npx -y @modelcontextprotocol/server-github', reason: '管理 issue' }) };
  const [callView, installView] = pendingActionViews([call, install], now);
  expect(callView).toMatchObject({ kind: 'MCP · 等你批准', program: 'GitHub / delete_issue' });
  expect(installView).toMatchObject({ command: 'npx -y @modelcontextprotocol/server-github', kind: 'MCP · 安装 server', program: '', title: '管理 issue' });
});

test('refreshes on action events only', () => {
  expect(isPendingActionEvent({ type: 'pi.action_pending' })).toBe(true);
  expect(isPendingActionEvent({ type: 'pi.action_completed' })).toBe(true);
  expect(isPendingActionEvent({ type: 'issue.updated' })).toBe(false);
});
