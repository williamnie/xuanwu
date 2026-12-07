import assert from 'node:assert/strict';
import test from 'node:test';

import { TASK_SCOPES, attentionTaskCount, defaultTaskScope, runningTaskCount, scopeCount, workGoalSummary } from './taskListModel.js';

const scope = id => TASK_SCOPES.find(item => item.id === id);

test('task scopes cover every status exactly once, with cancelled only under all', () => {
  // 「正在跑」是「进行中」的子集快捷筛选（2026-12-07），其余分组仍各管一组状态。
  assert.deepEqual(scope('running').statuses, ['in_progress']);
  const statuses = TASK_SCOPES.filter(item => item.id !== 'running').flatMap(item => item.statuses);
  assert.deepEqual(statuses.sort(), ['done', 'failed', 'in_progress', 'needs_user', 'todo', 'triage']);
  assert.deepEqual(TASK_SCOPES.find(scope => scope.id === 'all').statuses, []);
});

test('scope counts come from the work summary and stay blank when unknown', () => {
  const counts = { todo: 2, in_progress: 1, triage: 1, needs_user: 0, failed: 3, done: 4, total: 12 };
  assert.equal(scopeCount(scope('active'), counts), 3);
  assert.equal(scopeCount(scope('attention'), counts), 4);
  assert.equal(scopeCount(scope('all'), counts), 12);
  assert.equal(scopeCount(scope('active'), {}), '');
  assert.equal(runningTaskCount(counts), 1);
});

test('unscoped task entry chooses a nonempty group and searches across all groups', () => {
  const counts = { todo: 0, in_progress: 0, triage: 3, needs_user: 1, failed: 1, total: 7 };
  assert.equal(attentionTaskCount(counts), 5);
  assert.equal(defaultTaskScope(counts), 'attention');
  assert.equal(defaultTaskScope({ ...counts, todo: 2 }), 'active');
  assert.equal(defaultTaskScope({ ...counts, triage: 0, needs_user: 0, failed: 0 }), 'all');
  assert.equal(defaultTaskScope(counts, true), 'all');
});

test('goal previews skip section headings and use the first body text', () => {
  assert.equal(workGoalSummary('## 一句话目标\n\n- **查看** [结果](https://example.test) 并记录。\n## 做什么'), '查看 结果 并记录。');
  assert.equal(workGoalSummary('## Goal\n# More headings'), '');
  assert.equal(workGoalSummary('Keep a plain first line.\nAnother line'), 'Keep a plain first line.');
});
