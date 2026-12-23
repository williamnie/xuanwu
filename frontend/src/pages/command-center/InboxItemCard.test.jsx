import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import InboxItemCard from './InboxItemCard.jsx';
import { inboxItemsApi } from '../../api/inboxItems.js';
import { taskRequestCards } from './taskRequestsModel.js';

// TD-5 第 3 节：待我处理里的 Inbox 事项卡。全部为构造数据。
const CHAT = { id: 3, label: '演示会话', source: 'demo-im' };
const CARDS = {
  reply_draft: { kind: 'reply_draft', proposal_id: 'p-1', purpose: '确认周会时间', draft: '好的，三点见', quote: '周会改到三点可以吗？', chat: CHAT, releasable: false },
  reminder: { kind: 'reminder', proposal_id: 'p-2', title: '明早九点交周报', due_at: '2026-11-02T01:00:00.000Z', chat: CHAT, releasable: true },
  triage_issue: { kind: 'triage_issue', proposal_id: 'p-3', title: '导出按钮没反应', project_id: 'demo', chat: CHAT, releasable: true },
  autonomy_suggestion: { kind: 'autonomy_suggestion', attention_item_id: 12, rule_id: 7, title: '以后同类自动？演示会话', summary: '你已经连续批准了 5 次。', chat: CHAT },
  own_session_link: {
    kind: 'own_session_link', attention_item_id: 13, title: '演示会话：把安卓包传到内测', chat: CHAT, session: 'codex · 打签名 AAB',
    summary: '你凌晨已打好签名 AAB，还没传内测。\n要接着在「打签名 AAB」里做吗？',
    choices: [{ id: 'continue', label: '接着在那个会话里做' }, { id: 'new_issue', label: '另开一个任务' }, { id: 'not_related', label: '不是这个' }],
  },
  precedent_ask: {
    kind: 'precedent_ask', attention_item_id: 15, title: '同事A发来 3 个分支，也要部署到 Dev吗？', quote: '分支你收到没', summary: '最近 10 次你有 9 次都是「部署到 Dev」。', chat: CHAT,
    choices: [{ id: 'do', label: '部署到 Dev' }, { id: 'reply', label: '只确认收到' }, { id: 'ask', label: '问问对方' }, { id: 'skip', label: '不用管' }],
  },
  own_session_done: { kind: 'own_session_done', attention_item_id: 14, title: '演示会话：部署到 Dev', session: 'codex · 部署到 Dev', summary: '你已经部署好了。\n这个任务我关掉吧？', chat: null },
  todo_offer: { kind: 'todo_offer', attention_item_id: 16, title: '跟小周定下页面', quote: '今天得跟小周把页面定下来', summary: '你在「演示会话」里说了要做这件事，要不要记成待办？', chat: CHAT },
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

test('suggestion shows accept / decline', () => {
  const suggestion = render(CARDS.autonomy_suggestion);
  for (const text of ['AUTONOMY', '以后同类自动？演示会话', '你已经连续批准了 5 次。', '以后自动', '不用了']) expect(suggestion).toContain(text);
  expect(suggestion).toContain('data-tone="idle"');
});

test('inbox API exposes only supported card operations', () => {
  expect(Object.keys(inboxItemsApi).sort()).toEqual([
    'approve', 'closeAsEdited', 'completeTodo', 'digest', 'discard', 'dismissTodo', 'listTodos',
    'markHandled', 'reject', 'reopenTodo', 'respondOwnSessionDone', 'respondOwnSessionLink', 'respondPrecedentAsk', 'respondRule', 'respondSuggestion', 'respondTodoOffer', 'sendReply', 'undoClosed',
  ]);
});

test('the inbox source maps to inbox cards without regrouping', () => {
  const cards = taskRequestCards([
    { key: 'inbox:proposal:p-1', source: 'inbox', inbox: CARDS.reply_draft },
    { key: 'inbox:proposal:p-2', source: 'inbox', inbox: CARDS.reminder },
  ]);
  expect(cards.map(card => [card.key, card.kind, card.inbox.kind])).toEqual([
    ['inbox:proposal:p-1', 'inbox', 'reply_draft'],
    ['inbox:proposal:p-2', 'inbox', 'reminder'],
  ]);
});

test('own session cards say what was found, which session, and offer the choices from the hub', () => {
  const link = render(CARDS.own_session_link);
  for (const text of ['YOUR SESSION · demo-im · 演示会话', '演示会话：把安卓包传到内测', '你凌晨已打好签名 AAB，还没传内测。 要接着在「打签名 AAB」里做吗？',
    '你的会话：codex · 打签名 AAB', '接着在那个会话里做', '另开一个任务', '不是这个']) expect(link).toContain(text);
  expect(link).not.toContain('已经做完了');
  const done = render(CARDS.own_session_done);
  for (const text of ['ALREADY DONE', '这个任务我关掉吧？', '关掉', '留着']) expect(done).toContain(text);
});

test('a to-do offer quotes what you said and saves it only when you say yes', async () => {
  const { inboxActionSuccess, inboxCardActions } = await import('./inboxItemsModel.js');
  const html = render(CARDS.todo_offer);
  for (const text of ['SAVE AS TO-DO · demo-im · 演示会话', '跟小周定下页面', '今天得跟小周把页面定下来', '要不要记成待办？', '记下来', '不用']) expect(html).toContain(text);
  expect(inboxCardActions(CARDS.todo_offer).map(action => action.id)).toEqual(['save_todo', 'skip']);
  expect(inboxActionSuccess('todo_offer', 'save_todo')).toBe('已记成待办');
  expect(inboxActionSuccess('todo_offer', 'skip')).toBe('好的，不记了');
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push([String(url), JSON.parse(init.body)]); return new Response('{}', { headers: { 'content-type': 'application/json' } }); };
  try { await inboxItemsApi.respondTodoOffer(16, true); } finally { globalThis.fetch = original; }
  expect(calls[0][0]).toEndWith('/api/pi/inbox/todo-offers/16/respond');
  expect(calls[0][1]).toEqual({ accept: true });
});

test('own session link: later is a one-click button like the others', async () => {
  const { inboxCardActions } = await import('./inboxItemsModel.js');
  const inbox = { ...CARDS.own_session_link, choices: [...CARDS.own_session_link.choices, { id: 'later', label: '先不做，记成待办' }] };
  expect(inboxCardActions(inbox).map(action => action.id)).toEqual(['continue', 'new_issue', 'not_related', 'later']);
  expect(render(inbox)).toContain('先不做，记成待办');
});

test('own session link: other sessions go behind one switch button, not one button each', async () => {
  const { inboxCardActions, inboxActionSuccess, switchSessionChoices } = await import('./inboxItemsModel.js');
  const inbox = { ...CARDS.own_session_link, choices: [...CARDS.own_session_link.choices,
    { id: 'continue:codex:s2', label: '不是这个，改到「首页改版」里接着做' }, { id: 'continue:claude:s3', label: '不是这个，改到「上线脚本」里接着做' }] };
  expect(inboxCardActions(inbox).map(action => action.id)).toEqual(['continue', 'new_issue', 'not_related', 'switch_session']);
  expect(switchSessionChoices(inbox).map(choice => choice.id)).toEqual(['continue:codex:s2', 'continue:claude:s3']);
  const html = render(inbox);
  expect(html).toContain('换个会话');
  expect(html).not.toContain('首页改版');
  expect(inboxCardActions(CARDS.own_session_link).map(action => action.id)).not.toContain('switch_session');
  expect(inboxActionSuccess('own_session_link', 'continue:codex:s2', {})).toBe('已发进你选的会话，也记下这次关联错了');
  expect(inboxActionSuccess('own_session_link', 'later', {})).toBe('已记成待办，想做时在下面待办里找它');
});

test('skill runs read as the usual way of doing it, not as a skill', () => {
  const html = render({ kind: 'skill_run', proposal_id: 'p-9', title: '把新页面部署到 Dev', body: '部署 codex/ai-filter-remover', chat: CHAT });
  for (const text of ['USUAL WAY', '按上次的做法 · 部署 codex/ai-filter-remover', '照做']) expect(html).toContain(text);
  expect(html).not.toContain('SKILL');
});

test('precedent ask shows the message, the count and the choices from the hub, usual way first', async () => {
  const { inboxActionSuccess } = await import('./inboxItemsModel.js');
  const html = render(CARDS.precedent_ask);
  for (const text of ['SAME AS USUAL', '分支你收到没', '你有 9 次都是', '部署到 Dev', '只确认收到', '问问对方', '不用管']) expect(html).toContain(text);
  expect(html.indexOf('data-action="do"')).toBeLessThan(html.indexOf('data-action="reply"'));
  expect(inboxActionSuccess('precedent_ask', 'do', {})).toBe('已经开始做了');
  expect(inboxActionSuccess('precedent_ask', 'do', { needs_project: true })).toContain('选项目');
});
