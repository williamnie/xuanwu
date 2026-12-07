import assert from 'node:assert/strict';
import test from 'node:test';
import { tx } from '../../i18n/tx.js';
import {
  availableOriginTags,
  canSendMatterDraft,
  countMattersByTab,
  discussMatterPrompt,
  filterMatters,
  matterOriginTag,
  matterTabForStatus,
} from './mattersModel.js';

const SAMPLE = [
  { id: 1, title: '部署 Dev', status: 'waiting_user', project_id: 'movo', origin_kind: 'inbox_proposal', stale_draft_count: 1, intent_preview: '分支推上去了' },
  { id: 2, title: '比价买电脑', status: 'in_progress', project_id: '', origin_kind: 'owner_chat', stale_draft_count: 0, intent_preview: '预算两万内' },
  { id: 3, title: '等客户确认', status: 'waiting_others', project_id: 'movo', origin_kind: 'commitment', stale_draft_count: 0, intent_preview: '' },
  { id: 4, title: '关鱼缸灯', status: 'done', project_id: '', origin_kind: 'schedule', stale_draft_count: 0, intent_preview: '' },
  { id: 5, title: '日程同步', status: 'open', project_id: '', origin_kind: 'inbox_proposal', stale_draft_count: 0, intent_preview: '' },
];

test('classifies matters into tabs and counts open items accurately', () => {
  assert.equal(matterTabForStatus('waiting_user'), 'waiting');
  assert.equal(matterTabForStatus('open'), 'waiting');
  assert.equal(matterTabForStatus('in_progress'), 'in_progress');
  assert.equal(matterTabForStatus('waiting_others'), 'waiting_others');
  assert.equal(matterTabForStatus('done'), 'closed');
  assert.equal(matterTabForStatus('dropped'), 'closed');
  assert.deepEqual(countMattersByTab(SAMPLE), {
    waiting: 2,
    in_progress: 1,
    waiting_others: 1,
    closed: 1,
    all_open: 4,
  });
});

test('filters matters by tab, personal/project scope, origin tag and search query', () => {
  assert.deepEqual(filterMatters(SAMPLE, { tab: 'waiting' }).map(m => m.id), [1, 5]);
  assert.deepEqual(filterMatters(SAMPLE, { tab: 'all_open', scope: 'personal' }).map(m => m.id), [2, 5]);
  assert.deepEqual(filterMatters(SAMPLE, { tab: 'all_open', scope: 'project' }).map(m => m.id), [1, 3]);
  assert.deepEqual(filterMatters(SAMPLE, { tab: 'all_open', origin: tx('matters.origin.owner') }).map(m => m.id), [2]);
  assert.deepEqual(filterMatters(SAMPLE, { tab: 'all_open', query: '电脑' }).map(m => m.id), [2]);
  // 来源标签是大白话（2026-12-07），不再是 OWNER / INBOX 这类内部代号。
  assert.deepEqual(availableOriginTags(SAMPLE), ['matters.origin.schedule', 'matters.origin.message', 'matters.origin.owner', 'matters.origin.commitment'].map(key => tx(key)).sort());
  assert.equal(matterOriginTag('owner_chat'), tx('matters.origin.owner'));
  assert.equal(matterOriginTag('something_new'), tx('matters.origin.other'));
});

test('blocks sending stale, non-sendable or empty drafts on the frontend', () => {
  assert.equal(canSendMatterDraft({ stale: true, sendable: true, content: '已部署' }), false);
  assert.equal(canSendMatterDraft({ stale: false, sendable: false, content: '已部署' }), false);
  assert.equal(canSendMatterDraft({ stale: false, sendable: true, content: '   ' }), false);
  assert.equal(canSendMatterDraft({ stale: false, sendable: true, content: '已部署到 Dev' }), true);
});

test('builds a concise discussion prompt with the original intent quote', () => {
  const prompt = discussMatterPrompt({ id: 22, title: '需求同步', intent_preview: '下午三点开会' });
  assert.match(prompt, /#22/);
  assert.match(prompt, /下午三点开会/);
});
