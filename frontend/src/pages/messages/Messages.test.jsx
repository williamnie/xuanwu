import { expect, test } from 'bun:test';
import { readLocalizedSource as readFileSync } from '../../../test-support/localizedSource.js';
import { renderToStaticMarkup } from 'react-dom/server';
import { MessagesLayout } from './Messages.jsx';
import { DecisionRow, MessageRow, MessagesChatDetail } from './MessagesChatDetail.jsx';
import { MessagesChatItem, MessagesChatList, MessagesEmpty } from './MessagesChatList.jsx';
import { DEFAULT_FILTERS } from './messagesModel.js';

// TD-5 第 2 节：消息页组件。全部为构造数据。
const noop = () => {};
const tier = (effective, override = '') => ({ effective, from: override ? 'chat' : 'system', override });
const CHAT = {
  id: 7, source: 'alpha', chat_type: 'direct', label: '甲', tier: tier('context_only'), state: 'triaging', pending_count: 2,
  project_id: '', project_binding: 'none', last_error: '',
  last_message: { actor: '甲', is_self: false, content: '周五能交吗', occurred_at: '2026-10-01T02:00:00Z' },
};
const DETAIL = {
  chat: CHAT,
  people: [{ person_key: 'u-1', display_name: '甲' }],
  messages: [
    { id: 1, sender_key: 'u-1', is_self: false, origin: '', content: '周五能交吗', occurred_at: '2026-10-01T02:00:00Z',
      decision: { id: 3, conclusion: 'reply_draft', status: 'active' } },
    { id: 2, sender_key: 'me', is_self: true, origin: 'xuanwu_sent', content: '可以', occurred_at: '2026-10-01T02:05:00Z', decision: null },
  ],
  decisions: [{ id: 3, conclusion: 'reply_draft', purpose: '确认交付时间', status: 'active', proposal_id: 'p-1', memory_ids: [], links: {} }],
  triage_runs: [],
  has_more: true,
  next_before: 1,
};
const detailProps = {
  detail: DETAIL, onDecisionAction: noop, onLoadEarlier: noop, onNoticeAction: noop,
  onTierChange: noop, onTriageNow: noop,
};

test('single column renders only the active pane; desktop renders both', () => {
  const list = <span>LIST-PANE</span>;
  const detail = <span>DETAIL-PANE</span>;
  const split = renderToStaticMarkup(<MessagesLayout detail={detail} list={list} mode="split" />);
  expect(split).toContain('data-pane="split"');
  expect(split).toContain('LIST-PANE');
  expect(split).toContain('DETAIL-PANE');
  const onlyList = renderToStaticMarkup(<MessagesLayout detail={detail} list={list} mode="list" />);
  expect(onlyList).toContain('LIST-PANE');
  expect(onlyList).not.toContain('DETAIL-PANE');
  const onlyDetail = renderToStaticMarkup(<MessagesLayout detail={detail} list={list} mode="detail" />);
  expect(onlyDetail).not.toContain('LIST-PANE');
  expect(onlyDetail).toContain('DETAIL-PANE');
});

test('detail header has a back button only when a handler is given (narrow detail mode)', () => {
  expect(renderToStaticMarkup(<MessagesChatDetail {...detailProps} />)).not.toContain('返回会话列表');
  expect(renderToStaticMarkup(<MessagesChatDetail {...detailProps} onBack={noop} />)).toContain('返回会话列表');
});

test('detail shows header controls, facts, timeline with conclusion row, and a secondary triage button', () => {
  const html = renderToStaticMarkup(<MessagesChatDetail {...detailProps} />);
  // 档位是人话；会话不再绑定项目（personal-agent-experience 10.3）。
  expect(html).not.toContain('不绑定项目');
  expect(html).not.toContain('PROJECT');
  for (const text of ['ALPHA', '单聊', '只当背景', '跟随默认（只当背景）', '玄武对这个会话', '判断别处的事时会参考', '消息数', '2+', '待分拣',
    '上次分拣', '分拣中', '加载更早的消息', '周五能交吗', '玄武已发送', '回复草稿', '确认交付时间', '去处理草稿', '立即分拣']) {
    expect(html).toContain(text);
  }
  // 时间线顺序：消息 1 → 它的结论行 → 消息 2
  expect(html.indexOf('周五能交吗', html.indexOf('role="log"'))).toBeLessThan(html.indexOf('回复草稿'));
  expect(html.indexOf('回复草稿')).toBeLessThan(html.indexOf('>可以<'));
  // 本页不放主色实底按钮（spec 0.3）
  expect(html).not.toContain('btn-primary');
  expect(html).toContain('btn btn-secondary');
});

test('tier notice offers triaging the recent 20 after switching to triage', () => {
  const html = renderToStaticMarkup(<MessagesChatDetail {...detailProps} notice={{ text: '只对之后的消息生效。', action: '分拣最近 20 条' }} />);
  expect(html).toContain('只对之后的消息生效。');
  expect(html).toContain('分拣最近 20 条');
});

test('self messages are marked for the left hairline, not a bubble', () => {
  const self = renderToStaticMarkup(<MessageRow message={DETAIL.messages[1]} people={DETAIL.people} />);
  expect(self).toContain('data-self="true"');
  expect(self).toContain('>我<');
  const other = renderToStaticMarkup(<MessageRow message={DETAIL.messages[0]} people={DETAIL.people} />);
  expect(other).not.toContain('data-self');
  expect(other).toContain('>甲<');
});

test('ignore conclusions offer the chitchat rule; tones follow TD-5 2.2', () => {
  const html = renderToStaticMarkup(<DecisionRow decision={{ id: 9, conclusion: 'ignore', reason: 'chitchat', status: 'active', memory_ids: [] }} onAction={noop} />);
  expect(html).toContain('data-tone="muted"');
  expect(html).toContain('这是闲聊 → 以后这个人的闲聊都不用管');
  const issue = renderToStaticMarkup(<DecisionRow decision={{ id: 10, conclusion: 'triage_issue', reason: '修复', status: 'active', proposal_id: 'p', memory_ids: [] }} onAction={noop} />);
  expect(issue).toContain('data-tone="info"');
  const review = renderToStaticMarkup(<DecisionRow decision={{ id: 11, conclusion: 'needs_review', reason: 'not_covered', status: 'active', memory_ids: [] }} onAction={noop} />);
  expect(review).toContain('data-tone="error"');
});

test('chat list: needs-you / all / system tabs, active item indicator, real-item badge, triaging pulse dot', () => {
  const html = renderToStaticMarkup(
    <MessagesChatList chats={[{ ...CHAT, open_items: 1 }]} counts={{ needs: 1, all: 1, system: 2 }} filters={DEFAULT_FILTERS} onFiltersChange={noop} onRefresh={noop} onSelect={noop}
      selectedId={7} totalCount={1} />,
  );
  for (const text of ['需要你', '全部', '系统通知', 'ALPHA', 'aria-current="true"', '1 件', '甲：周五能交吗']) {
    expect(html).toContain(text);
  }
  // 未分拣的消息数不再当角标（"52 待处理"）。
  expect(html).not.toContain('2 待处理');
  expect(html).toContain('data-tone="running"');
  const none = renderToStaticMarkup(
    <MessagesChatList chats={[]} filters={{ view: 'needs' }} onFiltersChange={noop} onRefresh={noop}
      onSelect={noop} selectedId={0} totalCount={3} />,
  );
  expect(none).toContain('没有要你处理的会话');
  const item = renderToStaticMarkup(<MessagesChatItem active={false} chat={{ ...CHAT, pending_count: 0 }} onSelect={noop} />);
  expect(item).toContain('只当背景');
  expect(item).not.toContain('aria-current');
});

test('empty state stays neutral until plugin status is known', () => {
  const html = renderToStaticMarkup(<MessagesEmpty />);
  expect(html).toContain('还没有来源插件送来的会话');
  expect(html).toContain('lucide');
  expect(html).not.toContain('去启用');
  const unknown = renderToStaticMarkup(<MessagesEmpty onOpenPlugins={noop} />);
  expect(unknown).toContain('查看来源插件');
  expect(unknown).not.toContain('去启用');
});

test('enabled plugins with no chats show waiting copy even if another plugin is disabled', () => {
  for (const health of ['healthy', 'failed']) {
    const html = renderToStaticMarkup(<MessagesEmpty onOpenPlugins={noop} plugins={[
      { enabled: false }, { enabled: true, health: { state: health } },
    ]} />);
    expect(html).toContain('来源插件已启用，尚未收到会话');
    expect(html).toContain('查看来源插件');
    expect(html).not.toContain('去启用');
  }
});

test('enable action is shown only when no plugin is enabled', () => {
  for (const plugins of [[], [{ enabled: false }]]) {
    const html = renderToStaticMarkup(<MessagesEmpty onOpenPlugins={noop} plugins={plugins} />);
    expect(html).toContain('去启用');
    expect(html).not.toContain('来源插件已启用');
  }
});

test('stylesheet collapses to one column at 760px', () => {
  const css = readFileSync(new URL('./Messages.css', import.meta.url), 'utf8');
  const narrow = css.slice(css.indexOf('@media (max-width: 760px)'));
  expect(narrow).toContain('.messages-page { grid-template-columns: minmax(0, 1fr);');
  expect(css).toContain('grid-template-columns: var(--sidebar-width) minmax(0, 1fr);');
});

test('message attachments show names: images load on click, files download', () => {
  const html = renderToStaticMarkup(<MessageRow message={{ ...DETAIL.messages[0], attachments: [
    { index: 0, kind: 'image', name: '图片 1', ref: '5:0', cached: false },
    { index: 1, kind: 'file', name: '排期.xlsx', ref: '5:1', cached: false },
  ] }} people={DETAIL.people} />);
  for (const text of ['图片 1', '点开加载', '排期.xlsx', '下载']) expect(html).toContain(text);
  expect(html).not.toContain('<img');
});

test('message bodies render headings and GFM safely without fetching external images', () => {
  const html = renderToStaticMarkup(<MessageRow message={{ ...DETAIL.messages[0], content: '# Handoff\n\n**状态** [链接](https://example.org) [unsafe](javascript:alert) ![图](https://example.org/a.png) <script>bad()</script>' }} people={[]} />);
  expect(html).toContain('<h1>Handoff</h1>');
  expect(html).toContain('<strong>状态</strong>');
  expect(html).toContain('href="https://example.org"');
  expect(html).not.toContain('javascript:');
  expect(html).not.toContain('<img');
  expect(html).not.toContain('<script>');
});

test('ignore conclusions that are not chitchat do not offer the chitchat rule', () => {
  for (const reason of ['irrelevant', 'self_handled', 'irrelevant：已有回复草稿，补充了样式口径']) {
    const html = renderToStaticMarkup(<DecisionRow decision={{ id: 10, conclusion: 'ignore', reason, status: 'active', memory_ids: [] }} onAction={noop} />);
    expect(html).not.toContain('以后这个人的闲聊都不用管');
  }
});

test('legacy reason with an English code prefix shows only the Chinese explanation', () => {
  const html = renderToStaticMarkup(<DecisionRow decision={{ id: 11, conclusion: 'ignore', reason: 'irrelevant：已有回复草稿，补充了样式口径', status: 'active', memory_ids: [] }} onAction={noop} />);
  expect(html).toContain('已有回复草稿，补充了样式口径');
  expect(html).not.toContain('irrelevant');
  const bare = renderToStaticMarkup(<DecisionRow decision={{ id: 12, conclusion: 'ignore', reason: 'self_handled', status: 'active', memory_ids: [] }} onAction={noop} />);
  expect(bare).toContain('本人已处理');
});

test('run_skill conclusions get a Chinese pill instead of the raw conclusion name', () => {
  const html = renderToStaticMarkup(<DecisionRow decision={{ id: 13, conclusion: 'run_skill', reason: '孟浩请你把新页面发到 Dev', status: 'active', memory_ids: [] }} onAction={noop} />);
  expect(html).toContain('按上次的做法');
  expect(html).not.toContain('>run_skill');
});
