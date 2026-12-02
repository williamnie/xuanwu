import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildTimeline, chatBadge, chatPreview, chatUpdateFromEvent, conclusionView, decisionActions, detailFacts, filterChats,
  chatTitle, chatCounts, isSystemChat, paneMode, replaceChat, resolveSelection, sourceOptions, stateView, tierChangeNotice,
  triageProgress, triageResultText,
} from './messagesModel.js';

// TD-5 第 2 节：消息页模型。全部为构造数据，不含任何真实会话。
const tier = (effective, from = 'system', override = '') => ({ effective, from, override });
const CHATS = [
  { id: 1, source: 'alpha', chat_type: 'direct', label: '甲', tier: tier('triage'), state: 'collecting', pending_count: 2,
    last_message: { actor: '甲', is_self: false, content: '明天\n开会吗', occurred_at: '2026-10-01T02:00:00Z' } },
  { id: 2, source: 'beta', chat_type: 'group', label: '项目群', tier: tier('context_only'), state: 'idle', pending_count: 0, last_message: null },
  { id: 3, source: 'alpha', chat_type: 'group', label: '', chat_key: 'grp-3', tier: tier('triage', 'chat', 'triage'), state: 'failed', pending_count: 0,
    last_message: { actor: 'me', is_self: true, content: '收到', occurred_at: '2026-10-01T03:00:00Z' } },
];

test('760px single column: list first, detail after selecting, desktop always split', () => {
  assert.equal(paneMode({ narrow: false, selectedId: 0 }), 'split');
  assert.equal(paneMode({ narrow: false, selectedId: 2 }), 'split');
  assert.equal(paneMode({ narrow: true, selectedId: 0 }), 'list');
  assert.equal(paneMode({ narrow: true, selectedId: 2 }), 'detail');
});

test('selection: desktop picks the first chat, narrow never auto-opens detail, stale ids are cleared', () => {
  assert.equal(resolveSelection({ chats: CHATS, selectedId: 0, narrow: false }), 1);
  assert.equal(resolveSelection({ chats: CHATS, selectedId: 0, narrow: true }), 0);
  assert.equal(resolveSelection({ chats: CHATS, selectedId: 3, narrow: true }), 3);
  assert.equal(resolveSelection({ chats: CHATS, selectedId: 99, narrow: true }), 0);
  assert.equal(resolveSelection({ chats: CHATS, selectedId: 99, narrow: false }), 1);
  assert.equal(resolveSelection({ chats: [], selectedId: 0, narrow: false }), 0);
});

test('tabs: needs-you counts real open items, system accounts live in their own tab', () => {
  assert.deepEqual(sourceOptions(CHATS), ['alpha', 'beta']);
  const chats = [{ ...CHATS[0], open_items: 2 }, CHATS[1], { ...CHATS[2], tier: tier('excluded', 'system_account') }];
  assert.deepEqual(filterChats(chats, { view: 'needs' }).map(chat => chat.id), [1]);
  assert.deepEqual(filterChats(chats, { view: 'all' }).map(chat => chat.id), [1, 2]);
  assert.deepEqual(filterChats(chats, { view: 'system' }).map(chat => chat.id), [3]);
  assert.deepEqual(chatCounts(chats), { needs: 1, all: 2, system: 1 });
  assert.equal(isSystemChat(chats[2]), true);
});

test('list item: open items win over the attitude label; untriaged counts are not a badge; preview names the sender', () => {
  assert.deepEqual(chatBadge({ ...CHATS[0], open_items: 3 }), { text: '3 件', tone: 'warning' });
  assert.deepEqual(chatBadge(CHATS[0]), { text: '', tone: 'muted' });
  assert.deepEqual(chatBadge(CHATS[1]), { text: '只当背景', tone: 'muted' });
  assert.equal(chatPreview(CHATS[0]), '甲：明天 开会吗');
  assert.equal(chatPreview(CHATS[1]), '还没有消息');
  assert.equal(chatPreview(CHATS[2]), '我：收到');
});

test('state and conclusion colour mapping follows TD-5 2.2', () => {
  assert.equal(stateView('triaging').tone, 'running');
  assert.equal(stateView('collecting').tone, 'muted');
  assert.equal(stateView('failed').tone, 'error');
  assert.equal(stateView('waiting_model').tone, 'warning');
  for (const [conclusion, tone] of [['reply_draft', 'warning'], ['todo', 'warning'], ['triage_issue', 'info'], ['ignore', 'muted'],
    ['needs_review', 'error'], ['remember', 'muted']]) assert.equal(conclusionView(conclusion).tone, tone, conclusion);
});

test('timeline puts each active conclusion after the last loaded message it covers', () => {
  const messages = [
    { id: 10, content: 'a', decision: { id: 7, conclusion: 'ignore', status: 'active' } },
    { id: 11, content: 'b', decision: null },
    { id: 12, content: 'c', decision: { id: 8, conclusion: 'reply_draft', status: 'active' } },
    { id: 13, content: 'd', decision: { id: 8, conclusion: 'reply_draft', status: 'active' } },
    { id: 14, content: 'e', decision: { id: 6, conclusion: 'todo', status: 'superseded' } },
  ];
  const decisions = [{ id: 8, conclusion: 'reply_draft', purpose: '确认时间', links: { proposal: '/x' } }, { id: 7, conclusion: 'ignore', reason: 'chitchat' }];
  const items = buildTimeline(messages, decisions);
  assert.deepEqual(items.map(item => item.key), ['m10', 'd7', 'm11', 'm12', 'm13', 'd8', 'm14']);
  assert.equal(items[5].decision.purpose, '确认时间'); // 取完整结论（带 purpose / links）
});

test('conclusion row actions: chitchat only for chitchat ignores, inbox for drafts and pending items, memory link', () => {
  assert.deepEqual(decisionActions({ conclusion: 'ignore', reason: 'chitchat', status: 'active', memory_ids: [] }).map(action => action.kind), ['chitchat']);
  assert.deepEqual(decisionActions({ conclusion: 'ignore', reason: 'irrelevant', status: 'active', memory_ids: [] }), []);
  assert.deepEqual(decisionActions({ conclusion: 'reply_draft', status: 'active', proposal_id: 'p1', memory_ids: ['m1'] }).map(action => action.kind), ['open-inbox', 'open-memory']);
  assert.deepEqual(decisionActions({ conclusion: 'todo', status: 'active', attention_item_id: 4, memory_ids: [] }).map(action => action.label), ['查看待办']);
  assert.deepEqual(decisionActions({ conclusion: 'ignore', status: 'superseded' }), []);
});

test('fact strip: loaded count, pending, last triage and state', () => {
  const facts = detailFacts({
    chat: { state: 'triaging', pending_count: 3 }, messages: [{}, {}], has_more: true,
    triage_runs: [{ created_at: '2026-10-01T00:00:00Z', status: 'failed' }],
  }, () => 'T');
  assert.deepEqual(facts.map(fact => [fact.label, fact.value, fact.tone]), [
    ['消息数', '2+', undefined], ['待分拣', '3', 'warning'], ['上次分拣', 'T', 'error'], ['状态', '分拣中', 'running'],
  ]);
  assert.equal(detailFacts({ chat: { state: 'idle' }, messages: [], triage_runs: [] })[2].value, '—');
});

test('tier change to triage offers "triage recent 20"; triage results read in Chinese', () => {
  assert.deepEqual(tierChangeNotice({ tier_applies_to_future_only: true }), { text: '只对之后的消息生效。', action: '分拣最近 20 条' });
  assert.equal(tierChangeNotice({ tier_applies_to_future_only: false }), null);
  assert.equal(triageResultText({ result: 'scheduled', reopened: 0 }), '已安排分拣');
  assert.equal(triageResultText({ result: 'scheduled', reopened: 4 }), '已安排分拣，重新纳入 4 条消息');
  assert.equal(triageResultText({ result: 'nothing_pending' }), '没有待分拣的消息');
});

test('replaceChat keeps order', () => {
  assert.deepEqual(replaceChat(CHATS, { ...CHATS[1], label: 'x' }).map(chat => chat.label), ['甲', 'x', '']);
});

test('only inbox.chat_updated events with a chat id trigger refresh', () => {
  assert.equal(chatUpdateFromEvent({ type: 'inbox.chat_updated', payload: { chat_id: 5, reason: 'message' } }), 5);
  assert.equal(chatUpdateFromEvent({ type: 'inbox.chat_updated', payload: '{"chat_id":5}' }), 5);
  assert.equal(chatUpdateFromEvent({ type: 'inbox.chat_updated', payload: 'invalid' }), 0);
  assert.equal(chatUpdateFromEvent({ type: 'issue.updated', payload: { chat_id: 5 } }), 0);
  assert.equal(chatUpdateFromEvent({ type: 'inbox.chat_updated', payload: {} }), 0);
});

test('pending messages are queued only when automatic triage or a manual request can run them', () => {
  const detail = { chat: { state: 'collecting', pending_count: 3 } };
  assert.equal(triageProgress(detail, false), '3 条消息待分拣');
  assert.equal(triageProgress(detail, true), '已排队 · 3 条消息');
  detail.chat.manual_queued = true;
  assert.equal(triageProgress(detail, false), '已排队 · 3 条消息');
  detail.chat.attempts = 1;
  assert.equal(triageProgress(detail, false), '上次分拣失败，已排队重试');
  detail.chat.state = 'waiting_model';
  assert.equal(triageProgress(detail, false), '等待分拣模型可用');
  detail.chat.state = 'failed';
  detail.chat.manual_queued = false;
  assert.equal(triageProgress(detail, true), '上次分拣失败，已排队重试');
  assert.equal(triageProgress(detail, false), '分拣失败，可重新分拣');
  detail.chat.state = 'triaging';
  assert.equal(triageProgress(detail, false), '分拣中…');
  assert.equal(triageProgress({ chat: { state: 'idle' }, triage_runs: [{ status: 'invalid' }] }, false), '分拣完成，有消息需要复核');
});

test('known names win and missing group names are distinguishable without exposing the native ID', () => {
  const group = { id: 42, chat_key: 'cidABC123', chat_type: 'group', label: '群聊 …ABC123', last_message: { actor: '甲', sender_key: 'person-key' } };
  assert.equal(chatTitle(group), '甲参与的群聊 · 42');
  assert.equal(chatTitle({ ...group, label: '官网项目' }), '官网项目');
  assert.equal(chatTitle({ ...group, label: group.chat_key, last_message: null }), '未命名群聊 · 42');
});
