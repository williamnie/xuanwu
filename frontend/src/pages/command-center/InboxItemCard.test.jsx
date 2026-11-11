import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import InboxItemCard from './InboxItemCard.jsx';
import { taskRequestCards } from './taskRequestsModel.js';

// TD-5 第 3 节：待我处理里的 Inbox 事项卡。全部为构造数据。
const CHAT = { id: 3, label: '演示会话', source: 'demo-im' };
const CARDS = {
  reply_draft: { kind: 'reply_draft', proposal_id: 'p-1', purpose: '确认周会时间', draft: '好的，三点见', quote: '周会改到三点可以吗？', chat: CHAT, releasable: false },
  todo: { kind: 'todo', attention_item_id: 11, title: '交周报', due_at: '2026-11-03T09:00:00.000Z', chat: CHAT },
  reminder: { kind: 'reminder', proposal_id: 'p-2', title: '明早九点交周报', due_at: '2026-11-02T01:00:00.000Z', chat: CHAT, releasable: true },
  triage_issue: { kind: 'triage_issue', proposal_id: 'p-3', title: '导出按钮没反应', project_id: 'demo', chat: CHAT, releasable: true },
  autonomy_suggestion: { kind: 'autonomy_suggestion', attention_item_id: 12, rule_id: 7, title: '以后同类自动？演示会话', summary: '你已经连续批准了 5 次。', chat: CHAT },
  project_binding_suggestion: {
    kind: 'project_binding_suggestion', attention_item_id: 13, title: '把「演示会话」绑定到项目 Demo？',
    summary: '把「演示会话」绑定到项目 Demo？以后这个会话的工程活都归这个项目。你已经 3 次把这个会话的 issue 批准建在 Demo。', project_id: 'demo', project_name: 'Demo', chat: CHAT,
  },
};

const render = inbox => renderToStaticMarkup(<InboxItemCard inbox={inbox} />);
const buttons = html => [...html.matchAll(/<button[^>]*>/g)].map(match => match[0]);

test('every card action is a secondary button; no primary solid button on any card', () => {
  for (const inbox of Object.values(CARDS)) {
    const html = render(inbox);
    const list = buttons(html);
    expect(list.length).toBeGreaterThan(0);
    // 驳回是 secondary + danger（error 色边框与文字），仍不是实底。
    for (const button of list) expect(button).toMatch(/class="btn btn-secondary( btn-danger)?"/);
    expect(html).not.toContain('btn-primary');
  }
});

test('reply draft: quote, read-only draft textarea, purpose, and send / edit / discard', () => {
  const html = render(CARDS.reply_draft);
  for (const text of ['REPLY DRAFT · demo-im · 演示会话', '回复：确认周会时间', '周会改到三点可以吗？', '好的，三点见', '发送', '改了再发', '丢弃']) expect(html).toContain(text);
  expect(html).toMatch(/<blockquote class="inbox-item-quote">/);
  expect(html).toMatch(/<textarea[^>]*readonly/i);
  // "发送"需要二次确认：初次渲染不显示确认行。
  expect(html).not.toContain('确认发送');
});

test('cards never carry an approve-always button or scope select; that comes from the autonomy suggestion card', () => {
  for (const inbox of [CARDS.reply_draft, CARDS.reminder, CARDS.triage_issue]) {
    const html = render(inbox);
    expect(html).not.toContain('以后同类自动');
    expect(html).not.toContain('SCOPE');
  }
});

test('reminder and triage issue: approve / handled / danger reject; reject reasons stay hidden until asked', () => {
  const reminder = render(CARDS.reminder);
  for (const text of ['批准', '已处理', '驳回']) expect(reminder).toContain(text);
  expect(reminder).toMatch(/<button[^>]*class="btn btn-secondary btn-danger"[^>]*data-action="reject"/);
  expect(reminder).not.toContain('REJECT REASON');
  const issue = render(CARDS.triage_issue);
  for (const text of ['批准', '编辑', '已处理', '驳回', '建为 triage，不入队']) expect(issue).toContain(text);
  expect(issue).not.toContain('选项目并创建');
});

test('a triage issue without a confirmed project cannot be approved as-is: pick a project and create instead', () => {
  for (const inbox of [{ ...CARDS.triage_issue, project_id: '' }, { ...CARDS.triage_issue, project_confirmation_required: true }]) {
    const html = render(inbox);
    expect(html).toContain('选项目并创建');
    expect(html).not.toContain('data-action="approve"');
  }
});

test('todo shows title and due date with complete / ignore; suggestion shows accept / decline', () => {
  const todo = render(CARDS.todo);
  for (const text of ['TODO · demo-im · 演示会话', '交周报', '到期', '创建 Issue', '创建定时任务', '完成', '忽略']) expect(todo).toContain(text);
  const suggestion = render(CARDS.autonomy_suggestion);
  for (const text of ['AUTONOMY', '以后同类自动？演示会话', '你已经连续批准了 5 次。', '以后自动', '不用了']) expect(suggestion).toContain(text);
  expect(suggestion).toContain('data-tone="idle"');
});

test('project binding suggestion shows its summary with bind / decline', () => {
  const html = render(CARDS.project_binding_suggestion);
  for (const text of ['PROJECT BINDING · demo-im · 演示会话', '把「演示会话」绑定到项目 Demo？', '你已经 3 次', '绑定', '不用了']) expect(html).toContain(text);
  expect(html).toContain('data-action="bind"');
  expect(html.split('把「演示会话」绑定到项目 Demo？').length - 1).toBe(1);
  expect(html).toContain('data-tone="idle"');
});

test('the inbox source maps to inbox cards without regrouping', () => {
  const cards = taskRequestCards([
    { key: 'inbox:proposal:p-1', source: 'inbox', inbox: CARDS.reply_draft },
    { key: 'inbox:todo:11', source: 'inbox', inbox: CARDS.todo },
  ]);
  expect(cards.map(card => [card.key, card.kind, card.inbox.kind])).toEqual([
    ['inbox:proposal:p-1', 'inbox', 'reply_draft'],
    ['inbox:todo:11', 'inbox', 'todo'],
  ]);
});
