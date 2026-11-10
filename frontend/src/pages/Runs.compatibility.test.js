import { readSessionPageSource } from './sessions/sessionTestSources.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const appSource = [
  '../App.jsx',
  '../useAppNavigation.js',
  '../useAppReconciliation.js',
  '../useMobileSidebar.js',
].map((file) => readFileSync(new URL(file, import.meta.url), 'utf8')).join('\n');
const pageSource = readFileSync(new URL('./Runs.jsx', import.meta.url), 'utf8');
const detailSource = [
  './runs/RunDetail.jsx',
  './runs/RunSummary.jsx',
  './runs/RunEventPanels.jsx',
  './runs/RunDetailPrimitives.jsx',
  './runs/useRunEvents.js',
  './runs/runDetailFormat.js',
].map((file) => readFileSync(new URL(file, import.meta.url), 'utf8')).join('\n');
const sessionsSource = readSessionPageSource();
const sidebarSource = readFileSync(new URL('../components/AppSidebar.jsx', import.meta.url), 'utf8');
const modulesSource = readFileSync(new URL('./assistantModules.js', import.meta.url), 'utf8');
const clientSource = readFileSync(new URL('../api/runs.js', import.meta.url), 'utf8');

test('Runs is the canonical page while old Sessions navigation remains a deep-link adapter', () => {
  assert.match(appSource, /lazy\(\(\) => import\('\.\/pages\/Runs'\)\)/);
  assert.match(appSource, /resolveProductPage\(page\)/);
  assert.match(appSource, /const compatSessionRoute = resolvedPage === 'runs' && \(page === 'sessions'/);
  assert.match(appSource, /currentPage === 'runs'/);
  assert.match(modulesSource, /page: 'runs',[\s\S]*label: PRODUCT_NAV_LABELS\.runs/);
  assert.match(sidebarSource, /aria-label=\{navLabel\(item\)\}/);
  assert.doesNotMatch(sidebarSource, /aria-label="Sessions"/);
});

test('Runs list uses the canonical API and provider sessions keep Run authority separate from follow-up chat', () => {
  assert.match(clientSource, /request\(`\/api\/runs\?\$\{params\.toString\(\)\}`, options\)/);
  assert.match(clientSource, /request\(`\/api\/runs\/\$\{encodeURIComponent\(id\)\}`, options\)/);
  assert.match(pageSource, /runProviderSessionRef\(runDetail\)/);
  assert.match(detailSource, /label: '对话'/);
  assert.match(detailSource, /<Sessions/);
  assert.match(detailSource, /showEvidence=\{false\}/);
  assert.match(pageSource, /selectedSessionId=\{selectedSessionId\}[\s\S]*showEvidence=\{false\}/);
  assert.match(pageSource, /surface === 'run' \? \([\s\S]*<RunSidebar/);
  assert.match(pageSource, /surface === 'new-session' \? \([\s\S]*keepNewSessionRoute[\s\S]*showEvidence=\{false\}[\s\S]*showSidebar/);
  assert.match(sessionsSource, /if \(keepNewSessionRoute\) navigateTo\?\.\('runs', null, '', '', \{ sessionId: newSessionId \}\)/);
  assert.match(sessionsSource, /if \(keepNewSessionRoute\) navigateTo\?\.\('runs', null, '', '', \{ sessionId: id \}\)/);
  assert.match(sessionsSource, /showSidebar \? \(/);
  assert.match(sessionsSource, /observationNotice,/);
});

test('Runs list relies on SSE and only reconciles every thirty seconds while visible', () => {
  assert.match(pageSource, /RUN_RECONCILE_INTERVAL_MS\s*=\s*30_000/);
  assert.match(pageSource, /if \(!document\.hidden\) await loadFirstPage\(\{ silent: true \}\)/);
  assert.match(pageSource, /addEventListener\('visibilitychange'/);
  assert.match(pageSource, /if \(listRequest\.current\)[\s\S]*await listRequest\.current\.catch/);
  assert.match(pageSource, /await loadFirstPage\(\{ silent: true \}\)/);
});

test('Run controls remain audited without exposing migration internals in the product UI', () => {
  const controlSource = readFileSync(new URL('./runs/RunContextBar.jsx', import.meta.url), 'utf8');
  assert.match(pageSource, /<RunContextBar/);
  assert.match(controlSource, /runsApi\.controlRun\(run\.id, action, buildRunControlPayload/);
  assert.match(controlSource, /actions\.interrupt/);
  assert.match(controlSource, /actions\.resume/);
  assert.match(controlSource, /actions\.retry/);
  assert.doesNotMatch(pageSource, /兼容与迁移|Run source of truth:|最终删除门禁|setCompatibility/);
});
