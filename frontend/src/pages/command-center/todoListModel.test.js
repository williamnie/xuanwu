import assert from 'node:assert/strict';
import test from 'node:test';
import { todoRows } from './todoListModel.js';

// 本地时间构造，测试不依赖机器时区。
const local = (month, day, hour, minute = 0) => new Date(2026, month - 1, day, hour, minute).toISOString();
const now = new Date(local(11, 23, 10));
const base = { summary: '', due_at: '', closed_why: '', chat: { id: 1, label: '琳（单聊）', source: 'dingtalk' } };

test('open and closed todos become rows that say where they came from and how they were closed', () => {
  const rows = todoRows({
    closed_days: 14,
    open: [{ ...base, id: 1, title: '补测试账号', status: 'open', created_at: local(11, 23, 9, 30), closed_at: null, closed_by: '' }],
    closed: [
      { ...base, id: 2, title: '发公告', status: 'done', created_at: local(11, 19, 9), closed_at: local(11, 20, 9), closed_by: 'reply', closed_why: '你已经回复了' },
      { ...base, id: 3, title: '核对排期', status: 'dismissed', created_at: local(11, 19, 9), closed_at: local(11, 21, 9), closed_by: 'you', chat: null },
    ],
  }, now);
  assert.deepEqual(rows.open.map(row => [row.title, row.meta, row.open]), [['补测试账号', '琳（单聊） · 09:30', true]]);
  assert.deepEqual(rows.closed.map(row => [row.meta, row.note]), [
    ['已办 · 你回复后自动关掉 · 琳（单聊） · 11-20', '你已经回复了'],
    ['已忽略 · 你点的 · 11-21', ''],
  ]);
  assert.equal(rows.days, 14);
});

test('a missing list is empty', () => {
  assert.deepEqual(todoRows(null), { open: [], closed: [], days: 14 });
});
