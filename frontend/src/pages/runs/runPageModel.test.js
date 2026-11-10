import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildRunControlPayload,
  mergeRunGroups,
  mergeRunPages,
  providerLabel,
  runStatusLabel,
  runAvailableActions,
  runIssueId,
  runProviderSessionRef,
} from './runPageModel.js';

test('Run drill-down resolves the latest provider observation without exposing it as Run identity', () => {
  const run = fixtureRun({
    attempts: [
      attempt(1, 'codex', 'codex-thread-1', 'succeeded'),
      attempt(2, 'claude', 'claude-session-2', 'running', 'claude:claude-session-2'),
    ],
  });

  assert.equal(runProviderSessionRef(run), 'claude:claude-session-2');
  assert.equal(runIssueId(run), 662);
  assert.equal(runIssueId({ work_id: 'external:662' }), null);
});

test('Run pages merge by canonical Run id', () => {
  assert.deepEqual(mergeRunPages(
    [{ id: 'run-1', status: 'running' }],
    [{ id: 'run-1', status: 'succeeded' }, { id: 'run-2', status: 'running' }],
  ), [
    { id: 'run-1', status: 'succeeded' },
    { id: 'run-2', status: 'running' },
  ]);
});

test('grouped pages keep the refreshed count and latest Run when a task moves to page one', () => {
  const older = { work_id: 'a', id: 'run-1', run_count: 2, work_title: '同名任务' };
  const newer = { ...older, id: 'run-3', run_count: 3 };
  const other = { work_id: 'b', id: 'run-2', run_count: 1, work_title: '同名任务' };
  assert.deepEqual(mergeRunGroups([newer], [older, other]), [newer, other]);
});

test('legacy controls map to audited Run commands with fresh revisions', () => {
  const run = fixtureRun({ status: 'running', revision: 7, attempts: [attempt(1, 'codex', 'thread-1', 'running', '', 3)] });
  assert.deepEqual(runAvailableActions(run), { interrupt: true, resume: false, retry: false });
  assert.deepEqual(buildRunControlPayload(run, 'interrupt', {
    eventId: 'runs-ui:interrupt:1',
    occurredAt: '2026-07-16T08:00:00Z',
  }), {
    audit: {
      actor: { id: 'frontend:user', kind: 'user' },
      correlation_id: `runs-ui:${run.id}`,
      event_id: 'runs-ui:interrupt:1',
      occurred_at: '2026-07-16T08:00:00Z',
      reason: 'Runs UI requested interrupt',
    },
    expected_attempt_revision: 3,
    expected_revision: 7,
  });

  const succeeded = fixtureRun({ status: 'succeeded' });
  assert.deepEqual(runAvailableActions(succeeded), { interrupt: false, resume: false, retry: true });
});

function fixtureRun(overrides = {}) {
  return {
    attempts: [attempt(1, 'codex', 'thread-1', 'succeeded')],
    id: 'xw:run:issue_runs:issue-662-attempt-1',
    provider: 'codex',
    revision: 0,
    status: 'succeeded',
    work_id: 'xw:work:issues:662',
    ...overrides,
  };
}

function attempt(sequence, provider, sessionRef, status, observationRef = '', revision = 0) {
  return {
    agent_session_key: observationRef,
    provider_ref: {
      provider,
      session_ref: sessionRef,
      ...(observationRef ? { observation_ref: observationRef } : {}),
    },
    revision,
    sequence,
    status,
  };
}


test('provider and attempt labels keep missing values distinct from real statuses', () => {
  assert.equal(providerLabel('codex'), 'Codex');
  assert.equal(providerLabel('claude'), 'Claude');
  assert.equal(providerLabel('pi-coding-agent'), 'Pi Coding Agent');
  assert.equal(providerLabel('future-provider'), 'future-provider');
  assert.equal(providerLabel(''), '未知工具');
  assert.equal(runStatusLabel('interrupted'), '已中断');
  assert.equal(runStatusLabel('created'), '准备中');
});
