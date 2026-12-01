import { readStylesheet } from '../../../test-support/readStylesheet.js';
import assert from 'node:assert/strict';
import { readLocalizedSource as readFileSync } from '../../../test-support/localizedSource.js';

import test from 'node:test';

const runsCss = readStylesheet(new URL('./Runs.css', import.meta.url));

function ruleFor(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`(?:^|\\n)[ \\t]*${escaped}\\s*\\{([^}]*)\\}`));
  assert.ok(match, `missing CSS rule for ${selector}`);
  return match[1];
}

test('embedded Provider session constrains the transcript to the Run viewport', () => {
  const providerContentRule = ruleFor(runsCss, '.run-detail-content.provider-active');
  const drilldownRule = ruleFor(runsCss, '.run-provider-drilldown');

  assert.match(providerContentRule, /display:\s*flex/);
  assert.match(providerContentRule, /flex-direction:\s*column/);
  assert.match(providerContentRule, /overflow:\s*hidden/);
  assert.match(drilldownRule, /flex:\s*1/);
  assert.match(drilldownRule, /min-height:\s*0/);
});

test('grouped run history can scroll inside the sidebar at tablet sizes and in short drawers', () => {
  assert.match(runsCss, /@media \(min-width: 761px\) and \(max-width: 980px\)\s*\{\s*\.runs-page \.sessions-app-sidebar-slot:has\(\.runs-app-sidebar-panel\)\s*\{\s*display: flex/);
  assert.match(ruleFor(runsCss, '.runs-sidebar-scroll'), /min-height:\s*0/);
  assert.match(ruleFor(runsCss, '.runs-sidebar-scroll'), /overflow-y:\s*auto/);
  assert.match(ruleFor(runsCss, '.run-sidebar-count'), /flex-shrink:\s*0/);
  assert.match(ruleFor(runsCss, '.run-sidebar-title'), /text-overflow:\s*ellipsis/);
});

test('the new coding session shortcut occupies its own row above the runs heading and refresh', () => {
  const sidebar = readFileSync(new URL('./RunSidebar.jsx', import.meta.url), 'utf8');
  const [shortcuts, heading] = sidebar.split('<header className="runs-sidebar-heading">');
  assert.match(shortcuts, /className="sidebar-shortcut-items">\s*<button className="sidebar-shortcut-item runs-new-session-button"/);
  assert.match(shortcuts, /<span>新建编程会话<\/span>/);
  assert.match(heading.split('</header>')[0], /<h2[^>]*>执行记录<\/h2>\s*<button[^>]*aria-label="刷新执行记录"/);
  assert.match(ruleFor(runsCss, '.runs-app-sidebar-panel .runs-new-session-button'), /background: var\(--primary-gradient\)/);
  assert.match(ruleFor(runsCss, '.runs-page:has(.run-provider-drilldown .session-composer, .global-ask-composer-shell.expanded) .runs-new-session-button'), /background: var\(--button-secondary-bg\)/);
});
