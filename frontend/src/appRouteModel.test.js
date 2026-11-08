import assert from 'node:assert/strict';
import test from 'node:test';
import { appHashForRoute, appRouteFromHash, DEFAULT_APP_ROUTE } from './appRouteModel.js';

test('defaults to Dashboard only when the URL has no valid app route', () => {
  assert.deepEqual(appRouteFromHash(''), DEFAULT_APP_ROUTE);
  assert.deepEqual(appRouteFromHash('#/not-a-page'), DEFAULT_APP_ROUTE);
});

test('round-trips product pages and their selected entity parameters', () => {
  const routes = [
    { currentPage: 'work', selectedWorkId: 'xw:work:issues:917' },
    { currentPage: 'runs', selectedRunId: 'xw:run:issue_runs:issue-917-attempt-2' },
    { currentPage: 'runs', selectedSessionId: '019fc000-1111-7222-8333-123456789abc' },
    { currentPage: 'ask-xuanwu', selectedPiConversationId: 'pi:conversation/917' },
    { currentPage: 'settings', settingsSection: 'supervisor' },
    { currentPage: 'assistant', settingsSection: 'people' },
  ];

  for (const route of routes) {
    const parsed = appRouteFromHash(appHashForRoute(route));
    assert.equal(parsed.currentPage, route.currentPage === 'work' ? 'tasks' : route.currentPage);
    for (const [key, value] of Object.entries(route)) assert.equal(parsed[key], key === 'currentPage' && value === 'work' ? 'tasks' : value);
  }
});

test('retired Connections route is not routable and Settings sections are canonical', () => {
  assert.deepEqual(appRouteFromHash('#/connections'), DEFAULT_APP_ROUTE);
  assert.equal(appHashForRoute({ currentPage: 'settings', settingsSection: 'integrations' }), '#/settings?section=integrations');
});

test('keeps existing Handoff deep links compatible', () => {
  const route = {
    currentPage: 'work',
    selectedHandoffId: 'xw:handoff:derived:917',
    selectedWorkId: 'xw:work:issues:917',
  };
  const hash = appHashForRoute(route);

  assert.equal(hash, '#/tasks/xw%3Awork%3Aissues%3A917/delivery/xw%3Ahandoff%3Aderived%3A917');
  assert.deepEqual(appRouteFromHash(hash), {
    ...DEFAULT_APP_ROUTE,
    currentPage: 'tasks',
    selectedHandoffId: route.selectedHandoffId,
    selectedWorkId: route.selectedWorkId,
  });
});

test('keeps existing plain Work deep links compatible', () => {
  assert.deepEqual(appRouteFromHash('#/work/xw%3Awork%3Aissues%3A917'), {
    ...DEFAULT_APP_ROUTE,
    currentPage: 'tasks',
    selectedWorkId: 'xw:work:issues:917',
  });
});

test('preserves legacy route redirects', () => {
  assert.deepEqual(appRouteFromHash('#/issues?issueId=42'), {
    ...DEFAULT_APP_ROUTE,
    currentPage: 'tasks',
    selectedWorkId: 'xw:work:issues:42',
  });
  assert.deepEqual(appRouteFromHash('#/sessions?sessionId=provider-session'), {
    ...DEFAULT_APP_ROUTE,
    currentPage: 'runs',
    selectedSessionId: 'provider-session',
  });
});

test('prefers runId over sessionId when both are present', () => {
  assert.deepEqual(
    appRouteFromHash('#/runs?runId=run-2&sessionId=session-1'),
    {
      ...DEFAULT_APP_ROUTE,
      currentPage: 'runs',
      selectedRunId: 'run-2',
    },
  );
});

test('Work deep links can select one Run without leaving Work Detail', () => {
  const route = appRouteFromHash('#/work?workId=xw%3Awork%3Aissues%3A2&runId=xw%3Arun%3Aissue_runs%3Aissue-2-attempt-1');
  assert.equal(route.currentPage, 'tasks');
  assert.equal(route.selectedWorkId, 'xw:work:issues:2');
  assert.equal(route.selectedRunId, 'xw:run:issue_runs:issue-2-attempt-1');
  assert.equal(appHashForRoute(route), '#/tasks?workId=xw%3Awork%3Aissues%3A2&runId=xw%3Arun%3Aissue_runs%3Aissue-2-attempt-1');
  assert.equal(appRouteFromHash('#/work?runId=orphan').selectedRunId, '');
});

test('Task source links round-trip with scopes and projects and remain isolated from other pages', () => {
  for (const source of ['github', 'manual', '']) {
    const route = { ...DEFAULT_APP_ROUTE, currentPage: 'work', taskScope: 'attention', taskSource: source, filterProject: 'demo / one' };
    assert.deepEqual(appRouteFromHash(appHashForRoute(route)), { ...route, currentPage: 'tasks' });
    assert.equal(appRouteFromHash(appHashForRoute(route)).taskSource, source);
  }
  assert.equal(appRouteFromHash('#/work?source=other').taskSource, '');
  assert.equal(appRouteFromHash('#/settings?source=github').taskSource, '');
  assert.equal(appRouteFromHash('#/issues?source=github').taskSource, 'github');
  // A browser history entry is independently recoverable, without a retained component state.
  const history = ['#/work?source=github', '#/work?source=manual', '#/work'];
  assert.deepEqual([...history, ...history.slice().reverse()].map(hash => appRouteFromHash(hash).taskSource), ['github', 'manual', '', '', 'manual', 'github']);
});

test('Task list links can open a specific scope', () => {
  assert.equal(appRouteFromHash('#/work?scope=attention').taskScope, 'attention');
  assert.equal(appRouteFromHash('#/work?scope=bogus').taskScope, '');
  assert.equal(appHashForRoute({ currentPage: 'work', taskScope: 'attention' }), '#/tasks?scope=attention');
  assert.equal(appHashForRoute({ currentPage: 'work', selectedWorkId: 'xw:work:issues:1', taskScope: 'attention' }), '#/tasks?workId=xw%3Awork%3Aissues%3A1');
});


test('project task links round-trip encoded filters with scopes and legacy redirects', () => {
  const route = { currentPage: 'work', filterProject: '玄武 & demo/1', taskScope: 'all' };
  const parsed = appRouteFromHash(appHashForRoute(route));
  assert.equal(parsed.filterProject, route.filterProject);
  assert.equal(parsed.taskScope, 'all');
  assert.equal(appRouteFromHash('#/issues?project=demo').filterProject, 'demo');
  assert.equal(appRouteFromHash('#/work?project=').filterProject, '');
  assert.equal(appHashForRoute({ ...route, filterProject: '' }), '#/tasks?scope=all');
  assert.equal(appRouteFromHash('#/settings?project=demo').filterProject, '');
});

test('raw memory, import, triage, Soul and autonomy live in settings; old circle links follow (personal-agent-experience 3)', () => {
  assert.deepEqual(pick(appRouteFromHash('#/settings?section=advanced:memory')), { currentPage: 'settings', settingsSection: 'advanced:memory' });
  assert.deepEqual(pick(appRouteFromHash('#/assistant?section=memory')), { currentPage: 'settings', settingsSection: 'advanced:memory' });
  assert.deepEqual(pick(appRouteFromHash('#/pi-memory')), { currentPage: 'settings', settingsSection: 'advanced:memory' });
  assert.deepEqual(pick(appRouteFromHash('#/assistant?section=triage')), { currentPage: 'settings', settingsSection: 'advanced:triage' });
  assert.deepEqual(pick(appRouteFromHash('#/assistant?section=soul')), { currentPage: 'settings', settingsSection: 'preferences' });
  assert.deepEqual(pick(appRouteFromHash('#/assistant?section=people')), { currentPage: 'assistant', settingsSection: 'people' });
  assert.deepEqual(pick(appRouteFromHash('#/settings?section=advanced:activity')), { currentPage: 'settings', settingsSection: 'advanced:activity' });
});

function pick(route) {
  return { currentPage: route.currentPage, settingsSection: route.settingsSection };
}

test('external sessions get a dedicated Runs deep link without entering the provider-session route', () => {
  const hash = appHashForRoute({ currentPage: 'runs', selectedExternalSessionId: 'claude:remote-session' });
  assert.equal(hash, '#/runs?externalSessionId=claude%3Aremote-session');
  assert.equal(appRouteFromHash(hash).selectedExternalSessionId, 'claude:remote-session');
  assert.equal(appRouteFromHash(hash).selectedSessionId, '');
  assert.equal(appRouteFromHash(`${hash}&runId=run-1`).selectedExternalSessionId, '');
});
