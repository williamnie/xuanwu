import { readAppSource } from '../../test-support/readAppSource.js';
import assert from 'node:assert/strict';
import { readLocalizedSource as readFileSync } from '../../test-support/localizedSource.js';
import test from 'node:test';
import { appHashForRoute, appRouteFromHash } from '../appRouteModel.js';
import { PRODUCT_NAV_ITEMS } from './assistantModules.js';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

test('analytics can be opened, bookmarked and restored without falling back to home', () => {
  assert.equal(appRouteFromHash('#/analytics').currentPage, 'analytics');
  assert.equal(appHashForRoute({ currentPage: 'analytics' }), '#/analytics');
  assert.ok(PRODUCT_NAV_ITEMS.some(item => item.page === 'analytics'));
});

test('home answers "what needs me now": decisions first, progress as a few lines, no HUD or ops panel', () => {
  const home = read('./Dashboard.jsx');
  assert.match(home, /<TaskRequestsSection/);
  assert.match(home, /<HomeProgress/);
  assert.ok(home.indexOf('<TaskRequestsSection') < home.indexOf('<HomeProgress'));
  // personal-agent-experience 10.1：HUD 数字卡、装饰标签、自动运维分区、执行中卡片都不在首页。
  assert.doesNotMatch(home, /dashboard-hud|COMMAND_CENTER|ENV:|E2B-INSPIRED|AttentionSection|ActiveWorkSection|RecentDeliveriesSection/);
  assert.doesNotMatch(home, /DeliveryEffectivenessSection|CodexUsagePanel|eventsApi|JSON\.stringify/);
  assert.doesNotMatch(home, /dashboard-facts|dashboard-links|交给玄武/);
  assert.match(home, /<WorkEditorDialog/);
  // 自动运维挪到统计页。
  assert.match(read('./Analytics.jsx'), /<AttentionSection/);
  // 首页的进展摘要不放暂停 / 停止，点进执行记录。
  const progress = read('./command-center/HomeProgress.jsx');
  assert.doesNotMatch(progress, /controlRun|controlWork|暂停|停止/);
  assert.match(progress, /navigateTo\('runs'/);
});

test('page changes keep the revealed Suspense content and do not replay entry motion', () => {
  assert.match(readAppSource(), /startPageTransition\(\(\) => updateAppState/);
  assert.match(readAppSource(), /mainContentRef\.current\.scrollTop = 0/);
  assert.match(read('../App.css'), /\.main-content > \.animate-fade-in\s*\{\s*animation: none;/);
});
