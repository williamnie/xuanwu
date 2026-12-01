import { readSessionPageSource } from '../../test-support/sessionTestSources.js';
import assert from 'node:assert/strict';
import { readLocalizedSource as readFileSync } from '../../test-support/localizedSource.js';
import test from 'node:test';

const sessionsSource = readSessionPageSource();
const dashboardSource = readFileSync(new URL('./Dashboard.jsx', import.meta.url), 'utf8');
const projectsSource = [
  './Projects.jsx',
  './projects/useProjectsActions.js',
].map((file) => readFileSync(new URL(file, import.meta.url), 'utf8')).join('\n');
const runsSource = readFileSync(new URL('./Runs.jsx', import.meta.url), 'utf8');
const homeProgressSource = readFileSync(new URL('./command-center/HomeProgress.jsx', import.meta.url), 'utf8');
const attentionSource = readFileSync(new URL('./command-center/AttentionSection.jsx', import.meta.url), 'utf8');
const usageSource = readFileSync(new URL('../components/CodexUsagePanel.jsx', import.meta.url), 'utf8');

test('sessions page initial store refresh does not fetch global issue list or capabilities', () => {
  assert.match(sessionsSource, /refreshData\(\['projects'\]\)/);
  assert.doesNotMatch(sessionsSource, /refreshData\(\['projects', 'issues'\]\)/);
  assert.doesNotMatch(sessionsSource, /systemApi\.getCapabilities\(\)/);
});

test('dashboard does not hydrate the raw event feed', () => {
  assert.doesNotMatch(dashboardSource, /eventsApi|subscribeToEvents|activityTimeline/);
});

test('project writes avoid refreshAllData fan-out', () => {
  assert.doesNotMatch(projectsSource, /refreshAllData/);
  assert.match(projectsSource, /refreshData\(\['projects', 'workSummary'\]\)/);
});

test('production read paths have no all-pages Work helper or global Issue store slice', () => {
  const workApiSource = readFileSync(new URL('../api/work.js', import.meta.url), 'utf8');
  const dataStoreSource = readFileSync(new URL('../store/dataStore.js', import.meta.url), 'utf8');
  assert.doesNotMatch(workApiSource, /getAllWorks|function allPages/);
  assert.doesNotMatch(dataStoreSource, /workApi\.getIssues\(\)/);
  assert.doesNotMatch(dataStoreSource, /\bissues:\s*\[\]/);
});

test('Runs coalesces lifecycle refreshes, aborts stale reads, and loads detail only after selection', () => {
  assert.match(runsSource, /if \(listRequest\.current\)[\s\S]*await listRequest\.current\.catch/);
  assert.match(runsSource, /signal: controller\.signal/);
  assert.match(runsSource, /window\.setTimeout/);
  assert.doesNotMatch(runsSource, /window\.setInterval/);
  assert.doesNotMatch(runsSource, /runs\[0\]\?\.id\) setActiveRunId/);
  assert.match(runsSource, /silent \? mergeRunGroups\(firstPage, current\) : firstPage/);
});

test('Dashboard trusts bounded summaries instead of hydrating every card detail', () => {
  // 首页进展只发一个有界的 summary 请求（active_work + recent_deliveries + system_health），不逐条补详情。
  assert.doesNotMatch(homeProgressSource, /hydrateRunDetails|hydrateDeliveryStatuses|handoffsApi\.getHandoff|runsApi\.getRun/);
  assert.match(homeProgressSource, /getSummary\(\s*\{ limit: 5, sections: \['active_work', 'recent_deliveries', 'system_health'\] \}/);
  assert.match(homeProgressSource, /useEffect\(\(\) => \{\s*load\(\)/);
  assert.match(usageSource, /getProviderUsage\(\{ compact: true, refresh: true \}\)/);
  assert.match(usageSource, /Promise\.all\(/);
  assert.match(usageSource, /useEffect/);
  assert.doesNotMatch(usageSource, /setInterval/);
});

test('Dashboard request cleanup releases the active request before aborting it', () => {
  for (const source of [homeProgressSource, attentionSource]) {
    assert.match(
      source,
      /const activeRequest = requestRef\.current;\s*requestRef\.current = null;\s*activeRequest\?\.controller\.abort\(\);/,
    );
    assert.doesNotMatch(source, /return \(\) => requestRef\.current\?\.controller\.abort\(\)/);
  }
});
