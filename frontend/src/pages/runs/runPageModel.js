import { tx } from '../../i18n/tx.js';
const TERMINAL_RUN_STATUSES = new Set(['succeeded', 'failed', 'cancelled']);

export const RUN_REFRESH_EVENT_TYPES = new Set([
  'issue.runtime_updated',
  'issue.status_changed',
  'run.lifecycle.intent.v1',
  'run.lifecycle.outcome.v1',
  'run.lifecycle.run_materialized.v1',
]);

export function mergeRunPages(current, incoming) {
  const byId = new Map(current.map(run => [run.id, run]));
  incoming.forEach(run => byId.set(run.id, run));
  return [...byId.values()];
}

// 新执行会改变一组的代表 Run；刷新与翻页按任务身份合并，优先保留前一页。
export function mergeRunGroups(first, rest) {
  const seen = new Set(first.map(run => run.work_id));
  return [...first, ...rest.filter(run => !seen.has(run.work_id))];
}

export function runIssueId(run) {
  const match = /^xw:work:issues:([1-9]\d*)$/.exec(String(run?.work_id || ''));
  return match ? Number(match[1]) : null;
}

export function runProviderSessionRef(run) {
  const attempts = Array.isArray(run?.attempts) ? [...run.attempts].reverse() : [];
  for (const attempt of attempts) {
    const observationRef = text(attempt?.provider_ref?.observation_ref) || text(attempt?.agent_session_key);
    if (observationRef) return observationRef;
    const provider = text(attempt?.provider_ref?.provider) || text(run?.provider);
    const sessionRef = text(attempt?.provider_ref?.session_ref);
    if (provider && sessionRef) return `${provider}:${sessionRef}`;
  }
  return '';
}

export function runAvailableActions(run) {
  const latestAttempt = Array.isArray(run?.attempts) ? run.attempts.at(-1) : null;
  const active = run?.status === 'running' || run?.status === 'recovering';
  return {
    interrupt: active && latestAttempt?.status === 'running' && Boolean(runProviderSessionRef(run)),
    resume: active && latestAttempt?.status === 'succeeded' && Boolean(runProviderSessionRef(run)),
    retry: TERMINAL_RUN_STATUSES.has(run?.status) || (active && latestAttempt?.status === 'interrupted'),
  };
}

export function buildRunControlPayload(run, action, {
  correlationPrefix = 'runs-ui',
  eventId,
  occurredAt = new Date().toISOString(),
  prompt = '',
  reasonPrefix = 'Runs UI',
} = {}) {
  const latestAttempt = Array.isArray(run?.attempts) ? run.attempts.at(-1) : null;
  const payload = {
    audit: {
      actor: { id: 'frontend:user', kind: 'user' },
      correlation_id: `${correlationPrefix}:${run?.id || 'unknown'}`,
      event_id: text(eventId),
      occurred_at: occurredAt,
      reason: `${reasonPrefix} requested ${action}`,
    },
    expected_revision: Number(run?.revision || 0),
  };
  if (action === 'interrupt' || action === 'resume') {
    payload.expected_attempt_revision = Number(latestAttempt?.revision || 0);
  }
  if (action === 'resume') payload.prompt = text(prompt);
  return payload;
}

export function runStatusLabel(status) {
  return ({
    created: tx('s.runs.runPageModel.1'),
    cancelled: tx('s.runs.runPageModel.2'),
    failed: tx('s.runs.runPageModel.3'),
    interrupted: tx('s.runs.runPageModel.4'),
    recovering: tx('s.runs.runPageModel.5'),
    running: tx('s.runs.runPageModel.6'),
    succeeded: tx('s.runs.runPageModel.7'),
  })[status] || tx('s.runs.runPageModel.8');
}

export function providerLabel(provider) {
  return ({ codex: 'Codex', claude: 'Claude', 'pi-coding-agent': 'Pi Coding Agent', qoder: 'Qoder', antigravity: 'Antigravity' })[provider] || provider || tx('s.runs.runPageModel.9');
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}
