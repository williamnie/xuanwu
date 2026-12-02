import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { INBOX_SOURCES } from './inboxController.js';
import { SessionList } from './SessionsSection.jsx';
import { sessionRows } from './sessionListModel.js';

const card = { id: 'agent_session:codex:demo', subject_ref: { type: 'agent_session', id: 'codex:demo' }, headline: '修复会话卡', body: '需要我继续吗？', tone: 'wait',
  label: 'codex · 在问你', facts: [{ key: 'project', label: '项目', value: 'shop' }], secondary: [{ label: '先不看', decision: 'approve' }], updated_at: '2026-12-02T10:00:00Z' };

test('a session is one light row with its question, outside the decision inbox', () => {
  const html = renderToStaticMarkup(<SessionList rows={sessionRows({ sessions: [card] })} />);
  for (const text of ['你的会话', '修复会话卡', '需要我继续吗？', 'codex · 在问你 · shop', '看会话', '先不看', 'status-dot warning']) expect(html).toContain(text);
  expect(html).not.toContain('ds-request-card');
  expect(INBOX_SOURCES).not.toContain('agent_session_questions');
});

test('running continuations cannot be dismissed; nothing to show renders nothing', () => {
  const running = { ...card, tone: 'run', label: '在跑', secondary: [] };
  expect(sessionRows({ sessions: [running] })[0]).toMatchObject({ tone: 'running', dismissible: false });
  expect(renderToStaticMarkup(<SessionList rows={sessionRows({ sessions: [running] })} />)).not.toContain('先不看');
  expect(renderToStaticMarkup(<SessionList rows={sessionRows(null)} />)).toBe('');
});
