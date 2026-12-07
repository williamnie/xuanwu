import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readLocalizedSource as readFileSync } from '../../test-support/localizedSource.js';
import test from 'node:test';

import { PRODUCT_NAV_LABELS } from '../brand.js';
import {
  PRODUCT_COMPAT_ROUTE_REDIRECTS,
  PRODUCT_NAV_ITEMS,
  productNavPageForRoute,
  resolveProductPage,
} from './assistantModules.js';

const appSource = [
  '../App.jsx',
  '../useAppNavigation.js',
  '../useAppReconciliation.js',
  '../useMobileSidebar.js',
].map(path => readFileSync(new URL(path, import.meta.url), 'utf8')).join('\n');
const sidebarSource = readFileSync(new URL('../components/AppSidebar.jsx', import.meta.url), 'utf8');

// 2026-12-07 Web 改版：一级 待我处理 / 对话 / 任务 / 消息；执行记录、定时任务是任务的子视图，事项只留路由。
const EXPECTED_PAGES = [
  'inbox',
  'ask-xuanwu',
  'tasks',
  'messages',
  'runs',
  'automations',
  'matters',
  'assistant',
  'analytics',
  'settings',
];

test('product navigation has one ordered Xuanwu identity and centralized labels', () => {
  assert.deepEqual(PRODUCT_NAV_ITEMS.map(item => item.page), EXPECTED_PAGES);
  assert.deepEqual(
    PRODUCT_NAV_ITEMS.map(item => item.label),
    Object.values(PRODUCT_NAV_LABELS).filter(label => label !== PRODUCT_NAV_LABELS.projects),
  );
  assert.equal(new Set(PRODUCT_NAV_ITEMS.map(item => item.page)).size, PRODUCT_NAV_ITEMS.length);
  assert.equal(new Set(PRODUCT_NAV_ITEMS.map(item => item.label)).size, PRODUCT_NAV_ITEMS.length);
  assert.deepEqual(new Set(PRODUCT_NAV_ITEMS.map(item => item.availability)), new Set(['available', 'compatibility']));
  assert.equal(PRODUCT_NAV_ITEMS.find(item => item.page === 'settings')?.placement, 'footer');
  assert.deepEqual(PRODUCT_NAV_ITEMS.filter(item => item.placement === 'primary').map(item => item.page), ['inbox', 'ask-xuanwu', 'tasks', 'messages']);
  assert.deepEqual(PRODUCT_NAV_ITEMS.filter(item => item.placement === 'secondary').map(item => item.page), ['assistant', 'analytics']);
  assert.equal(PRODUCT_NAV_ITEMS.find(item => item.page === 'matters')?.placement, 'subview');
  assert.equal(PRODUCT_NAV_ITEMS.find(item => item.page === 'runs')?.placement, 'subview');
  assert.equal(productNavPageForRoute('runs'), 'tasks');
  assert.equal(productNavPageForRoute('sessions'), 'tasks');
  assert.equal(productNavPageForRoute('matters'), 'inbox');
  assert.equal(PRODUCT_NAV_ITEMS.find(item => item.page === 'analytics')?.placement, 'secondary');
  assert.equal(PRODUCT_NAV_ITEMS.find(item => item.page === 'automations')?.placement, 'subview');
  assert.equal(productNavPageForRoute('automations'), 'tasks');
  assert.equal(productNavPageForRoute('cron'), 'tasks');
  assert.doesNotMatch(sidebarSource, /PI_ASSISTANT_NAV_ITEMS|PRODUCT_TERMS\.supervisor|pi-assistant-nav/);

  const primaryPages = PRODUCT_NAV_ITEMS.filter(item => item.placement === 'primary').map(item => item.page);
  const codePrefixMatch = sidebarSource.match(/const NAV_CODE_PREFIX = \{([\s\S]*?)\};/);
  assert.ok(codePrefixMatch, 'NAV_CODE_PREFIX must exist in AppSidebar.jsx');
  const codePrefixMap = Object.fromEntries(
    Array.from(codePrefixMatch[1].matchAll(/['"]?([a-zA-Z0-9-]+)['"]?:\s*['"](\d+)['"]/g), ([, page, code]) => [page, code])
  );
  primaryPages.forEach((page, index) => {
    const expectedCode = String(index + 1).padStart(2, '0');
    assert.equal(
      codePrefixMap[page],
      expectedCode,
      `Primary nav item "${page}" at index ${index} should have code prefix "${expectedCode}", but got "${codePrefixMap[page]}"`
    );
  });

  const dashboardSource = readFileSync(new URL('./Dashboard.jsx', import.meta.url), 'utf8');
  const workBoardSource = [
  './WorkBoard.jsx',
  './work/WorkBoardHeader.jsx',
].map(path => readFileSync(new URL(path, import.meta.url), 'utf8')).join('\n');
  const runSidebarSource = readFileSync(new URL('./runs/RunSidebar.jsx', import.meta.url), 'utf8');
  const piChatSource = readFileSync(new URL('./PiChat.jsx', import.meta.url), 'utf8');
  const automationsSource = readFileSync(new URL('./Automations.jsx', import.meta.url), 'utf8');
  const analyticsSource = readFileSync(new URL('./Analytics.jsx', import.meta.url), 'utf8');

  // 待我处理不再挂工程控制台的页码标签，只显示日期（personal-agent-experience 10.1）。
  assert.doesNotMatch(dashboardSource, /COMMAND_CENTER/);
  assert.match(dashboardSource, /todayLine\(\)/);
  assert.doesNotMatch(workBoardSource, /WORK_LEDGER|ACTIVE_TASKS/);
  assert.match(runSidebarSource, />执行记录</);
  assert.doesNotMatch(runSidebarSource, /RUN_INSPECTOR|TELEMETRY: RUNTIME/);
  assert.doesNotMatch(piChatSource, /04 ASK_XUANWU/);
  assert.doesNotMatch(automationsSource, /08 AUTOMATION_LOOPS/);
  assert.doesNotMatch(analyticsSource, /07 TELEMETRY_ANALYTICS/);
});

test('legacy page ids redirect into canonical product routes without replacing hidden detail routes', () => {
  assert.deepEqual(PRODUCT_COMPAT_ROUTE_REDIRECTS, {
    'command-center': 'inbox',
    work: 'tasks',
    dashboard: 'inbox',
    'pi-chat': 'ask-xuanwu',
    issues: 'tasks',
    sessions: 'runs',
    cron: 'automations',
    'pi-automations': 'automations',
    'pi-approvals': 'inbox',
    'attention-inbox': 'inbox',
    'pi-inbox': 'inbox',
    'pi-memory': 'assistant',
    projects: 'settings',
  });
  for (const [legacyPage, canonicalPage] of Object.entries(PRODUCT_COMPAT_ROUTE_REDIRECTS)) {
    assert.equal(resolveProductPage(legacyPage), canonicalPage);
  }
  assert.equal(resolveProductPage('issues'), 'tasks');
  assert.equal(resolveProductPage('attention-inbox'), 'inbox');
  assert.equal(resolveProductPage('pi-inbox'), 'inbox');
  assert.equal(resolveProductPage('projects'), 'settings');
  assert.equal(productNavPageForRoute('issues'), 'tasks');
  assert.equal(productNavPageForRoute('pi-inbox'), 'inbox');
  assert.equal(productNavPageForRoute('pi-memory'), 'assistant');
  assert.equal(productNavPageForRoute('pi-activity'), 'settings');
  assert.equal(productNavPageForRoute('projects'), 'settings');
  assert.equal(resolveProductPage('handoffs'), 'handoffs');
  assert.equal(PRODUCT_NAV_ITEMS.some(item => item.page === 'handoffs'), false);
});

test('App routes canonical pages to the currently verified compatibility surfaces', () => {
  assert.match(appSource, /appRouteFromHash\(globalThis\.location\?\.hash\)/);
  assert.match(appSource, /history\[replace \? 'replaceState' : 'pushState'\]/);
  assert.match(appSource, /addEventListener\('popstate', syncBrowserRoute\)/);
  assert.match(appSource, /resolveProductPage\(page\)/);
  assert.match(appSource, /recordLegacyRoute\(\{ family: page, target: resolvedPage \}\)/);
  assert.match(appSource, /workIdFromIssueId\(entityId\)/);
  assert.match(appSource, /currentPage === 'inbox'[\s\S]*<Dashboard navigateTo=\{navigateTo\} \/>/);
  assert.match(appSource, /currentPage === 'ask-xuanwu'[\s\S]*<PiChat[\s\S]*initialConversationId=\{selectedPiConversationId\}[\s\S]*onConversationChange=\{rememberPiConversation\}/);
  assert.match(appSource, /currentPage === 'automations'[\s\S]*<TaskSubviewTabs active="automations"[\s\S]*<Automations \/>/);
  assert.doesNotMatch(appSource, /pages\/Connections|currentPage === 'connections'/);
  assert.match(appSource, /currentPage === 'settings'[\s\S]*settingsSection \|\| 'preferences'/);
  assert.doesNotMatch(appSource, /currentPage === 'projects'|<Projects/);
  assert.doesNotMatch(appSource, /AttentionInbox|currentPage === 'attention-inbox'|currentPage === 'pi-inbox'/);
});

test('retired Inbox and Settings placeholders have no remaining frontend consumer', () => {
  for (const path of [
    './AttentionInbox.jsx',
    './AttentionInbox.css',
    './AssistantSettingsPlaceholders.jsx',
  ]) {
    assert.equal(existsSync(new URL(path, import.meta.url)), false);
  }

  const sectionsSource = readFileSync(new URL('./AssistantSettingsSections.jsx', import.meta.url), 'utf8');
  const workDetailSource = readFileSync(new URL('./WorkDetail.jsx', import.meta.url), 'utf8');
  const assistantApiSource = readFileSync(new URL('../api/assistant.js', import.meta.url), 'utf8');
  assert.doesNotMatch(sectionsSource, /SettingsPlaceholderPanel|AssistantSettingsPlaceholders/);
  assert.doesNotMatch(workDetailSource, /navigateTo\('inbox'\)/);
  assert.doesNotMatch(workDetailSource, /navigateTo\('attention-inbox'\)/);
  for (const retiredMutation of [
    'updatePiAttentionItem',
    'ignorePiAttentionItem',
    'reintakePiAttentionItem',
    'startPiAttentionDomainSkill',
    'approvePiActionProposal',
    'rejectPiActionProposal',
  ]) {
    assert.doesNotMatch(assistantApiSource, new RegExp(retiredMutation));
  }
});
