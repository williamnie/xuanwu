import assert from 'node:assert/strict';
import { readLocalizedSource as readFileSync } from '../test-support/localizedSource.js';
import test from 'node:test';

const source = readFileSync(new URL('./useAppReconciliation.js', import.meta.url), 'utf8');

test('the app-level SSE subscription survives page navigation', () => {
  // 订阅 effect 一旦依赖 currentPage，切页就会退订到 0 个订阅者，共享 EventSource 被关闭重建。
  const subscription = source.slice(source.indexOf('// 订阅 SSE 实时变更'));
  const deps = subscription.match(/\}, \[([^\]]*)\]\);/)[1];
  assert.doesNotMatch(deps, /currentPage/);
  assert.match(source, /getReconcileSlices\(currentPageRef\.current\)/);
  assert.match(source, /\}, \[refreshData\]\);/);
});
