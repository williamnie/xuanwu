import { expect, test } from 'bun:test';
import {
  inboxActionSuccess, inboxCardActions, inboxCardView, inboxCreateDraft, inboxIssueDraft, inboxTodoDraft, proposalExecutionError,
  rejectReasonError, replyDraftError,
} from './inboxItemsModel.js';

// TD-5 第 3 节：Inbox 事项卡的纯函数模型。全部为构造数据。
const ids = inbox => inboxCardActions(inbox).map(action => action.id);

test('actions per card kind; no approve-always on cards', () => {
  expect(ids({ kind: 'reply_draft' })).toEqual(['send', 'edit', 'discard']);
  expect(ids({ kind: 'todo' })).toEqual(['create_issue', 'create_cron', 'complete', 'dismiss']);
  expect(ids({ kind: 'reminder', releasable: true })).toEqual(['approve', 'handled', 'reject']);
  expect(ids({ kind: 'triage_issue', project_id: 'demo', releasable: true })).toEqual(['approve', 'edit_issue', 'handled', 'reject']);
  expect(ids({ kind: 'triage_issue', project_id: '' })).toEqual(['edit_issue', 'handled', 'reject']);
  expect(ids({ kind: 'triage_issue', project_id: 'demo', project_confirmation_required: true })).toEqual(['edit_issue', 'handled', 'reject']);
  expect(ids({ kind: 'autonomy_suggestion' })).toEqual(['accept', 'decline']);
  expect(ids({ kind: 'unknown' })).toEqual([]);
  expect(inboxCardActions({ kind: 'triage_issue' }).find(action => action.id === 'edit_issue').label).toBe('选项目并创建');
  expect(inboxCardActions({ kind: 'reminder' }).find(action => action.id === 'reject').danger).toBe(true);
});

test('reject needs a reason; other needs a sentence', () => {
  expect(rejectReasonError('', '')).toBe('请选一个驳回原因');
  expect(rejectReasonError('handled', '')).toBe('请选一个驳回原因');
  expect(rejectReasonError('ignore', '')).toBe('');
  expect(rejectReasonError('other', '  ')).toBe('选「其他原因」时请写一句');
  expect(rejectReasonError('other', '在开玩笑')).toBe('');
  expect(rejectReasonError('todo', '字'.repeat(201))).toBe('原因不能超过 200 字');
});

test('editing a triage issue prefills title, body, project and enqueues by default', () => {
  const inbox = {
    kind: 'triage_issue', proposal_id: 'p-3', title: '导出按钮没反应', summary: '导出按钮没反应', body: '用户说点了没反应',
    project_id: 'demo', chat: { source: 'demo-im', label: '演示会话' },
  };
  expect(inboxIssueDraft(inbox)).toEqual({
    id: 'proposal-p-3', title: '导出按钮没反应', goal: '用户说点了没反应\n\n来源：demo-im · 演示会话', project_id: 'demo', status: 'todo',
  });
  expect(inboxCreateDraft(inbox)).toEqual(inboxIssueDraft(inbox));
  expect(inboxCreateDraft({ kind: 'todo', attention_item_id: 1, title: '交周报' }).id).toBe('todo-1');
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

test('only autonomy suggestions retain accept / decline success messages', () => {
  expect(inboxActionSuccess('autonomy_suggestion', 'accept')).toBe('以后同类自动执行');
  expect(inboxActionSuccess('autonomy_suggestion', 'decline')).toBe('好的，继续问你');
  expect(inboxActionSuccess('unknown', 'bind')).toBe('已处理');
});

test('own session results explain a fallback instead of pretending it was sent', () => {
  expect(inboxActionSuccess('own_session_link', 'continue')).toBe('已发进你的会话');
  expect(inboxActionSuccess('own_session_link', 'continue', { fallback_reason: '电脑离线' })).toBe('发不进那个会话（电脑离线），已改为另开');
  expect(inboxActionSuccess('own_session_done', 'close')).toBe('已关掉');
});
