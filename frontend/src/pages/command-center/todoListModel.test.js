import assert from 'node:assert/strict';
import test from 'node:test';
import { todoDue, todoRows } from './todoListModel.js';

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

test('due dates: a bare date lasts the whole day, a time is overdue once passed', () => {
  const due = value => { const view = todoDue(value, now); return view && [view.state, view.text]; };
  assert.equal(due(''), null);
  assert.deepEqual(due('2026-11-22'), ['overdue', '已过期 · 11-22']);
  assert.deepEqual(due('2026-11-23'), ['today', '今天到期']);
  assert.deepEqual(due('2026-11-24'), ['later', '到期 11-24']);
  assert.deepEqual(due(local(11, 23, 9)), ['overdue', '已过期 · 09:00']);
  assert.deepEqual(due(local(11, 23, 18)), ['today', '今天到期 18:00']);
  assert.deepEqual(due(local(11, 25, 18)), ['later', '到期 11-25 18:00']);
});

test('overdue and due-today todos come first; the rest keep newest first and carry what the create dialogs need', () => {
  const todo = (id, due_at) => ({ ...base, id, title: `t${id}`, due_at, status: 'open', created_at: local(11, 22, 9) });
  const rows = todoRows({ open: [todo(5, ''), todo(4, '2026-11-30'), todo(3, '2026-11-23'), todo(2, ''), todo(1, '2026-11-20')] }, now);
  assert.deepEqual(rows.open.map(row => row.id), [1, 3, 5, 4, 2]);
  assert.deepEqual(rows.open[0].source, { kind: 'todo', attention_item_id: 1, title: 't1', summary: '', due_at: '2026-11-20', chat: base.chat });
});
