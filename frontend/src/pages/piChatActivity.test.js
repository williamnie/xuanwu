import assert from 'node:assert/strict';
import test from 'node:test';
import { appendPiTurnDelta, applyPiTurnTool } from './piChatTurn.js';
import { piToolEventActivity, piConversationDetailState } from './piChatRuntimeState.js';
import { activitySummary } from './piChatActivitySummary.js';
import { translate } from '../i18n/translations.js';

const t = (key, variables) => translate('zh-CN', key, variables);

test('tool events build one live reply that later receives the streamed text', () => {
  let items = [{ id: 'u', role: 'user', text: '部署下' }];
  items = applyPiTurnTool(items, 'turn-1', { id: 'c1', name: 'issue_query', label: '1179', state: 'running' }, 'conv');
  items = applyPiTurnTool(items, 'turn-1', { id: 'c1', name: 'issue_query', label: '', state: 'done' }, 'conv');
  items = appendPiTurnDelta(items, 'turn-1', '查好了', 'conv');
  assert.equal(items.length, 2);
  assert.deepEqual(items[1].tools, [{ id: 'c1', name: 'issue_query', label: '1179', state: 'done' }]);
  assert.equal(items[1].text, '查好了');
  assert.equal(items[1].meta.live, true);
});

test('summary says what is happening now and how many tools were used', () => {
  const tools = [
    { id: 'a', name: 'issue_query', label: '1179', state: 'done' },
    { id: 'b', name: 'host_shell', label: 'git status', state: 'running' },
  ];
  assert.equal(activitySummary({ list: [], running: true, t, text: '' }), '正在想…');
  assert.equal(activitySummary({ list: tools, running: true, t, text: '' }), '正在调用 host_shell · git status · 已用 2 个');
  assert.equal(activitySummary({ list: tools.slice(0, 1), running: true, t, text: '好' }), '正在回复… · 已用 1 个');
  assert.equal(activitySummary({ list: [{ ...tools[0], state: 'error' }, tools[0]], running: false, t }), '用了 2 个工具 · 1 个出错');
});

test('global bus tool events and reloaded running turns restore the same tool records', () => {
  assert.deepEqual(piToolEventActivity({
    agent_event_type: 'tool_execution_end',
    payload: JSON.stringify({ tool_call_id: 'c1', tool_name: 'issue_query', is_error: true }),
  }), { id: 'c1', name: 'issue_query', label: '', state: 'error' });
  assert.equal(piToolEventActivity({ agent_event_type: 'message_update', payload: '{}' }), null);
  const restored = piConversationDetailState({
    runtime_status: 'running', active_turn_id: 't', active_text: '', active_tools: [{ id: 'c1', name: 'x', label: '', state: 'running' }],
    transcript: [{ id: 'h', role: 'assistant', text: '旧回复', tools: [{ id: 'c0', name: 'y', label: '', state: 'done' }] }],
  }, 'conv');
  assert.equal(restored.transcript[0].tools.length, 1);
  assert.deepEqual(restored.transcript[1].tools.map((tool) => tool.id), ['c1']);
});
