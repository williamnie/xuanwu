import assert from 'node:assert/strict';
import test from 'node:test';
import {
  RUN_EVENT_SCAN_LIMIT,
  eventPageCursor,
  eventsWithinAttempt,
  mergeRunEventPages,
  mergeRunTranscriptPage,
  runAttemptProviderSessionRef,
  runCostView,
  runEventInitialBeforeId,
  runLogSummary,
  runTerminalNotices,
  selectedRunAttempt,
} from './runDetailModel.js';

test('Attempt selection and provider observation preserve Run identity', () => {
  const run = fixtureRun();
  assert.equal(runAttemptProviderSessionRef(run.attempts[0], run), 'codex:thread-codex');
  assert.equal(runAttemptProviderSessionRef(run.attempts[1], run), 'claude:session-claude');
  assert.equal(runAttemptProviderSessionRef({ provider_ref: { provider: 'pi-coding-agent', session_ref: 'pi-session-1' } }, run), 'pi-coding-agent:pi-session-1');
  assert.equal(runAttemptProviderSessionRef({ provider_ref: { provider: 'qoder', session_ref: 'qoder-session-1' } }, run), 'qoder:qoder-session-1');
  assert.equal(runAttemptProviderSessionRef({ provider_ref: { observation_ref: 'raw-session', provider: 'claude' } }, run), 'claude:raw-session');
  assert.equal(selectedRunAttempt(run, run.attempts[0].id)?.kind, 'initial');
  assert.equal(selectedRunAttempt(run, 'missing')?.kind, 'recovery');
});

test('failed and recovery Attempt windows keep logs scoped to the selected turn', () => {
  const run = fixtureRun();
  const recovery = run.attempts[1];
  const events = [
    event(100, '2026-07-17T00:00:05Z', 'initial failed'),
    event(101, '2026-07-17T00:01:05Z', 'recovery started'),
    event(102, '2026-07-17T00:02:05Z', 'later run'),
  ];
  assert.deepEqual(eventsWithinAttempt(events, recovery, run).map(item => item.id), [101]);
  assert.equal(runEventInitialBeforeId(run, recovery), '102');
});

test('un-pinned selection follows resume and recovery while manual selection stays pinned', () => {
  const run = fixtureRun();
  const initial = { ...run, attempts: [run.attempts[0]] };
  assert.equal(selectedRunAttempt(initial)?.id, 'attempt-1');
  assert.equal(selectedRunAttempt(run)?.id, 'attempt-2');
  const resumed = { ...run, attempts: [...run.attempts, { id: 'attempt-3', kind: 'resume' }] };
  assert.equal(selectedRunAttempt(resumed)?.id, 'attempt-3');
  assert.equal(selectedRunAttempt(resumed, 'attempt-1')?.id, 'attempt-1');
  // 手动选中当时的最新尝试，也应视为固定。
  assert.equal(selectedRunAttempt(resumed, 'attempt-2')?.id, 'attempt-2');
  assert.equal(selectedRunAttempt(resumed, 'removed')?.id, 'attempt-3');
});

test('terminal notices collapse a single attempt and identical outcomes but preserve distinct failures', () => {
  const attempt = { id: 'a1', status: 'failed', terminal: { reason: '检查失败' } };
  const run = { status: 'failed', terminal: { reason: '检查失败' }, attempts: [attempt] };
  assert.deepEqual(runTerminalNotices(run, attempt), [{ scope: 'run', status: 'failed', reason: '检查失败' }]);
  assert.deepEqual(runTerminalNotices({ ...run, terminal: {} }, attempt), [{ scope: 'run', status: 'failed', reason: '检查失败' }]);
  const multiple = { ...run, attempts: [attempt, { id: 'a2' }] };
  assert.equal(runTerminalNotices(multiple, attempt).length, 1);
  const different = { ...multiple, terminal: { reason: '恢复失败' } };
  assert.deepEqual(runTerminalNotices(different, attempt), [
    { scope: 'attempt', status: 'failed', reason: '检查失败' },
    { scope: 'run', status: 'failed', reason: '恢复失败' },
  ]);
  assert.equal(runTerminalNotices({ ...different, attempts: [attempt] }, attempt).length, 1);
  assert.deepEqual(runTerminalNotices({ status: 'running' }, { status: 'interrupted' }), [{ scope: 'attempt', status: 'interrupted', reason: '' }]);
  assert.deepEqual(runTerminalNotices({ status: 'running' }, { status: 'running' }), []);
});

test('long raw logs remain cursor-paged, deduplicated, ordered, and capped', () => {
  const first = Array.from({ length: 400 }, (_, index) => event(index + 201, '2026-07-17T00:00:05Z', `line ${index}`));
  const earlier = Array.from({ length: 200 }, (_, index) => event(index + 1, '2026-07-17T00:00:04Z', `earlier ${index}`));
  const merged = mergeRunEventPages(first, earlier);
  assert.equal(merged.length, RUN_EVENT_SCAN_LIMIT);
  assert.equal(merged[0].id, 101);
  assert.equal(merged.at(-1).id, 600);
  assert.equal(eventPageCursor(earlier), '1');
});

test('log summaries prefer readable payload fields and never render unbounded lines', () => {
  const summary = runLogSummary(event(1, '2026-07-17T00:00:00Z', 'x'.repeat(600)), 40);
  assert.equal(summary.length, 40);
  assert.match(summary, /…$/);
  assert.equal(runLogSummary({ id: 2, type: 'run.lifecycle.intent.v1', payload: '{}' }), 'run.lifecycle.intent.v1');
});

test('cost presentation preserves unavailable money and provider-neutral token totals', () => {
  assert.deepEqual(runCostView({
    money: { amount_micros: null, basis: 'unavailable', currency: '' },
    usage: {
      cached_input_tokens: 1234,
      completeness: 'complete',
      input_tokens: 2000,
      output_tokens: 300,
      reasoning_output_tokens: 20,
      total_tokens: 2300,
    },
  }), {
    cachedInput: '1,234',
    completeness: 'complete',
    completenessLabel: '用量统计完整',
    input: '2,000',
    money: '暂无费用数据',
    output: '300',
    reasoning: '20',
    total: '2,300',
  });
});

test('Run transcript messages restore bounded commentary omitted by provider summary pages', () => {
  const page = {
    data: [{
      id: 'turn-1',
      items: [
        { id: 'user-1', type: 'userMessage', content: [{ type: 'input_text', text: 'fix it' }] },
        { id: 'final-1', type: 'agentMessage', phase: 'final_answer', text: 'done' },
      ],
    }],
    nextCursor: 'older',
  };
  const transcript = {
    data: [
      { id: 'comment-1', provider_turn_id: 'turn-1', type: 'agentMessage', phase: 'commentary', text: 'checking' },
      { id: 'final-1', provider_turn_id: 'turn-1', type: 'agentMessage', phase: 'final_answer', text: 'done' },
    ],
  };

  const merged = mergeRunTranscriptPage(page, transcript);
  assert.equal(merged.nextCursor, 'older');
  assert.deepEqual(merged.data[0].items.map(item => item.id), ['user-1', 'comment-1', 'final-1']);
});

function fixtureRun() {
  return {
    ended_at: '2026-07-17T00:02:00Z',
    id: 'xw:run:issue_runs:issue-701-attempt-1',
    progress: {
      phase_summary: [
        { attempt_id: 'attempt-1', last_event_id: 100 },
        { attempt_id: 'attempt-2', last_event_id: 101 },
      ],
      source_event_range: { last_id: 101 },
    },
    provider: 'codex',
    started_at: '2026-07-17T00:00:00Z',
    attempts: [
      {
        ended_at: '2026-07-17T00:01:00Z',
        id: 'attempt-1',
        kind: 'initial',
        provider_ref: { observation_ref: 'codex:thread-codex', provider: 'codex', session_ref: 'thread-codex', turn_ref: 'turn-codex' },
        started_at: '2026-07-17T00:00:00Z',
        status: 'failed',
      },
      {
        ended_at: '2026-07-17T00:02:00Z',
        id: 'attempt-2',
        kind: 'recovery',
        provider_ref: { provider: 'claude', session_ref: 'session-claude', turn_ref: 'turn-claude' },
        started_at: '2026-07-17T00:01:01Z',
        status: 'succeeded',
      },
    ],
  };
}

function event(id, createdAt, text) {
  return { created_at: createdAt, id, payload: JSON.stringify({ text }), type: 'issue.log' };
}


test('unknown cost stays unknown while reported zero and partial usage remain distinguishable', () => {
  assert.equal(runCostView().total, '—');
  assert.equal(runCostView().money, '暂无费用数据');
  assert.equal(runCostView().completenessLabel, '暂无用量数据');
  const partial = runCostView({ usage: { total_tokens: 0, completeness: 'partial' }, money: { amount_micros: 0, currency: 'USD' } });
  assert.equal(partial.total, '0');
  assert.equal(partial.money, 'USD 0.000000');
  assert.equal(partial.completenessLabel, '用量统计不完整');
});

test('completed summary replaces native process items while the live turn stays unchanged', () => {
  const live = { id: 'live', items: [{ id: 'working', type: 'agentMessage', text: 'working' }] };
  const summary = { id: 'summary', provider_turn_id: 'done', type: 'agentMessage', text: '本轮摘要',
    turn_summary: { session_id: 'session', turn_id: 'done', node_id: 'node', available: false } };
  const page = { data: [{ id: 'done', items: [{ id: 'old', type: 'agentMessage', text: 'old process' }] }, live] };
  const merged = mergeRunTranscriptPage(page, { data: [summary] });
  assert.deepEqual(merged.data[0].items, [summary]);
  assert.deepEqual(merged.data[0].turn_summary, summary.turn_summary);
  assert.deepEqual(merged.data[1], live);
});

test('summary-only pages keep newest-first ordering expected by the session viewer', () => {
  const data = ['one', 'two'].map((id, index) => ({ id, provider_turn_id: id, type: 'agentMessage', text: id,
    created_at: `2026-11-16T00:00:0${index}Z`, turn_summary: { turn_id: id, available: false } }));
  assert.deepEqual(mergeRunTranscriptPage({ data: [] }, { data }).data.map(turn => turn.id), ['two', 'one']);
});
