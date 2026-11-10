import assert from 'node:assert/strict';
import test from 'node:test';
import { appendWorkPage, normalizeLanePage, refreshWorkPage } from './workKanbanModel.js';

const work = id => ({ id: `xw:work:issues:${id}`, updated_at: '2026-11-10T00:00:00Z' });
const page = (ids, next) => ({ items: ids.map(work), page: 1, page_size: 2, next_cursor: next, has_more: Boolean(next) });

test('刷新已展开列仅替换首页范围，保留末尾游标和被新条目挤出首页的任务', () => {
  const first = refreshWorkPage(null, page([8, 7], 'one'), 2);
  const two = appendWorkPage(first, page([6, 5], 'two'));
  const fresh = refreshWorkPage(two, page([9, 7], 'fresh'), 2);
  assert.deepEqual(fresh.items, [9, 7, 6, 5].map(work));
  assert.equal(fresh.page, 2);
  assert.equal(fresh.nextCursor, 'two');
  assert.deepEqual(refreshWorkPage(two, page([10, 9], 'fresh'), 2).items, [10, 9, 8, 7, 6, 5].map(work));
  assert.deepEqual(refreshWorkPage(two, page([9], ''), 2).items, [work(9)]);
});

test('无游标的分组第一页使用总页数判断能否加载更多，未知历史总数不冒充零', () => {
  assert.equal(normalizeLanePage({ page: 1, total_pages: 3 }, 20).hasMore, true);
  assert.equal(normalizeLanePage({}, 20, 'not_loaded').total, undefined);
});
