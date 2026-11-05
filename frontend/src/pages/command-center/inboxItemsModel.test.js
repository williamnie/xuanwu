import { expect, test } from 'bun:test';
import { inboxActionSuccess, inboxCardActions, inboxCardView, inboxTodoDraft, proposalExecutionError, replyDraftError } from './inboxItemsModel.js';

// TD-5 第 3 节：Inbox 事项卡的纯函数模型。全部为构造数据。
const ids = inbox => inboxCardActions(inbox).map(action => action.id);

test('actions per card kind; approve-always only when the action is releasable', () => {
  expect(ids({ kind: 'reply_draft' })).toEqual(['send', 'edit', 'discard']);
  expect(ids({ kind: 'todo' })).toEqual(['create_issue', 'create_cron', 'complete', 'dismiss']);
  expect(ids({ kind: 'reminder', releasable: true })).toEqual(['approve', 'approve_always', 'reject']);
  expect(ids({ kind: 'triage_issue', releasable: false })).toEqual(['approve', 'reject']);
  expect(ids({ kind: 'reminder' })).toEqual(['approve', 'reject']);
  expect(ids({ kind: 'autonomy_suggestion' })).toEqual(['accept', 'decline']);
  expect(ids({ kind: 'unknown' })).toEqual([]);
});

test('reply drafts never offer approve-always even if a payload claims releasable', () => {
  expect(ids({ kind: 'reply_draft', releasable: true })).not.toContain('approve_always');
});

test('send is the only action that asks for confirmation; edit toggles its label', () => {
  const actions = inboxCardActions({ kind: 'reply_draft' });
  expect(actions.filter(action => action.confirm).map(action => action.id)).toEqual(['send']);
  expect(inboxCardActions({ kind: 'reply_draft' }, { editing: true }).find(action => action.id === 'edit').label).toBe('取消修改');
});

test('card view: mono label with source and chat, title and detail', () => {
  const chat = { label: '甲', source: 'demo-im' };
  expect(inboxCardView({ kind: 'reply_draft', purpose: '确认时间', chat })).toMatchObject({ label: 'REPLY DRAFT · demo-im · 甲', title: '回复：确认时间', tone: 'warning' });
  expect(inboxCardView({ kind: 'reply_draft' }).title).toBe('回复草稿');
  expect(inboxCardView({ kind: 'todo', title: '交周报' }).detail).toBe('没有到期时间');
  expect(inboxCardView({ kind: 'triage_issue', title: 'bug', project_confirmation_required: true }).detail).toBe('项目待定 · 需确认项目 · 建为 triage，不入队');
  expect(inboxCardView({ kind: 'autonomy_suggestion', summary: '连续批准 5 次' })).toMatchObject({ label: 'AUTONOMY', tone: 'idle', detail: '连续批准 5 次' });
});

test('reply draft validation matches the backend limit', () => {
  expect(replyDraftError('  ')).toBe('回复内容不能为空');
  expect(replyDraftError('好'.repeat(2001))).toBe('回复不能超过 2000 字');
  expect(replyDraftError('好的')).toBe('');
});

test('execution failures after approval are surfaced', () => {
  expect(proposalExecutionError({ executions: [{ execution_status: 'completed' }] })).toBe('');
  expect(proposalExecutionError({ executions: [{ execution_status: 'failed', error: 'inbox chat has no reply target' }] })).toBe('inbox chat has no reply target');
  expect(proposalExecutionError(null)).toBe('');
  expect(inboxActionSuccess('reminder', 'approve')).toBe('已建提醒');
  expect(inboxActionSuccess('triage_issue', 'approve')).toBe('已建 triage issue');
});

test('issue and cron drafts carry the original todo, deadline and source even with a Chinese title', () => {
  const draft = inboxTodoDraft({ title: '交周报', summary: '列出发布结果', attention_item_id: 5, due_at: '2026-11-03', chat: { label: '产品群', source: 'ding' } });
  expect(draft).toMatchObject({ id: 'todo-5', title: '交周报' });
  for (const text of ['交周报', '列出发布结果', '原待办到期', '待办 #5', 'ding', '产品群']) expect(draft.goal).toContain(text);
});
