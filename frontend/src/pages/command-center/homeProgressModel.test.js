import assert from 'node:assert/strict';
import test from 'node:test';
import { deliveryRows, progressRows, systemLine } from './homeProgressModel.js';

const NOW = new Date('2026-11-06T02:00:00.000Z');

test('progress rows open the running run, fall back to the task, and mark waiting work', () => {
  const rows = progressRows({ items: [
    { id: 'w1', status: 'in_progress', title: '工具页部署到 dev', updated_at: '2026-11-06T01:50:00.000Z', latest_run: { id: 'r9', status: 'running', phase: 'executing', progress: { latest: { summary: '跑测试', occurred_at: '2026-11-06T01:58:00.000Z' } } } },
    { id: 'w2', status: 'needs_user', title: '', updated_at: '2026-11-06T01:00:00.000Z', latest_run: null },
  ] }, NOW);
  assert.deepEqual(rows.map(row => [row.runId, row.workId, row.tone]), [['r9', 'w1', 'running'], ['', 'w2', 'warning']]);
  assert.equal(rows[1].title, '未命名任务');
  assert.match(rows[0].meta, /跑测试/);
});

test('deliveries show at most three tasks, each with its newest result', () => {
  const rows = deliveryRows({ items: [
    { id: 'h5', work_id: 'w1', issue: { id: 1, status: 'done', title: '交付 1' }, result: '已修好，尚未上线。', updated_at: '2026-11-06T01:50:00.000Z' },
    { id: 'h4', work_id: 'w1', issue: { id: 1, title: '交付 1' }, result: '旧结果' },
    ...[2, 3, 4].map(n => ({ id: `h-${n}`, work_id: `w${n}`, issue: { id: n, title: `交付 ${n}` } })),
  ] }, NOW);
  assert.deepEqual(rows.map(row => row.title), ['#1 交付 1', '#2 交付 2', '#3 交付 3']);
  assert.equal(rows[0].result, '已修好，尚未上线。');
  assert.ok(rows[0].time);
  assert.equal(rows[1].result, '');
  assert.deepEqual(rows.map(row => row.tone), ['success', 'idle', 'idle']);
  assert.deepEqual(deliveryRows(undefined), []);
});

test('status line only changes color when you need to act', () => {
  assert.deepEqual(systemLine({ backendOnline: true, health: { summary: { warnings: [] } } }).tone, 'active');
  assert.equal(systemLine({ backendOnline: true, health: { summary: { warnings: [{ message: '磁盘快满了' }] } } }).detail, '磁盘快满了');
  assert.equal(systemLine({ backendOnline: false }).tone, 'error');
});
