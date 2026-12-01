import { tx } from '../../i18n/tx.js';
export const RUN_EVENT_PAGE_SIZE = 100;
export const RUN_EVENT_SCAN_LIMIT = 500;

export function runAttemptProviderSessionRef(attempt, run = {}) {
  const provider = text(attempt?.provider_ref?.provider) || text(run?.provider);
  const observationRef = text(attempt?.provider_ref?.observation_ref) || text(attempt?.agent_session_key);
  if (observationRef) return observationRef.includes(':') ? observationRef : (provider ? `${provider}:${observationRef}` : '');
  const sessionRef = text(attempt?.provider_ref?.session_ref);
  return provider && sessionRef ? `${provider}:${sessionRef}` : '';
}

// 没有手动固定的 ID 时，每次投影更新都跟随最新尝试。
export function selectedRunAttempt(run, pinnedAttemptId = '') {
  const attempts = Array.isArray(run?.attempts) ? run.attempts : [];
  return attempts.find(attempt => attempt.id === pinnedAttemptId) || attempts.at(-1) || null;
}

export function runTerminalNotices(run, attempt) {
  const problemStatuses = ['failed', 'interrupted', 'cancelled'];
  const attemptProblem = problemStatuses.includes(attempt?.status);
  const runProblem = problemStatuses.includes(run?.status);
  const attemptReason = text(attempt?.terminal?.reason);
  const runReason = text(run?.terminal?.reason);
  const singleAttempt = run?.attempts?.length === 1;
  const sameProblem = attempt?.status === run?.status && attemptReason === runReason;
  const notices = [];
  if (attemptProblem && !(runProblem && (singleAttempt || sameProblem))) {
    notices.push({ scope: 'attempt', status: attempt.status, reason: attemptReason });
  }
  if (runProblem) {
    notices.push({ scope: 'run', status: run.status, reason: runReason || (singleAttempt && attemptProblem ? attemptReason : '') });
  }
  return notices;
}

export function runEventInitialBeforeId(run, attempt = null) {
  const ended = text(attempt?.ended_at) || (!attempt ? text(run?.ended_at) : '');
  if (!ended) return '';
  const summaries = Array.isArray(run?.progress?.phase_summary) ? run.progress.phase_summary : [];
  const scoped = attempt?.id ? summaries.filter(item => item.attempt_id === attempt.id) : summaries;
  const lastEventId = Math.max(0, ...scoped.map(item => positiveInteger(item?.last_event_id)));
  const fallback = positiveInteger(run?.progress?.source_event_range?.last_id);
  const anchor = lastEventId || fallback;
  return anchor ? String(anchor + 1) : '';
}

export function eventsWithinAttempt(events = [], attempt = null, run = {}) {
  const startedAt = timestamp(attempt?.started_at || run?.started_at);
  const endedAt = timestamp(attempt?.ended_at || (!attempt ? run?.ended_at : '')) || Number.POSITIVE_INFINITY;
  return events.filter(event => {
    const occurredAt = timestamp(event?.created_at);
    return occurredAt >= startedAt && occurredAt <= endedAt;
  });
}

export function mergeRunEventPages(current = [], incoming = [], maximum = RUN_EVENT_SCAN_LIMIT) {
  const merged = new Map();
  [...current, ...incoming].forEach(event => {
    const id = positiveInteger(event?.id);
    if (id) merged.set(id, event);
  });
  const ordered = [...merged.values()].sort((left, right) => positiveInteger(left.id) - positiveInteger(right.id));
  return ordered.length > maximum ? ordered.slice(-maximum) : ordered;
}

export function eventPageCursor(events = []) {
  const ids = events.map(event => positiveInteger(event?.id)).filter(Boolean);
  return ids.length ? String(Math.min(...ids)) : '';
}

export function runLogSummary(event, maximum = 280) {
  const payload = jsonObject(event?.payload);
  const runEvent = object(payload.run_event);
  const source = object(runEvent.source);
  const value = [
    payload.text,
    payload.error,
    payload.status,
    payload.command,
    payload.raw_method,
    payload.type,
    source.method,
    event?.type,
  ].map(text).find(Boolean) || 'Raw event';
  return truncate(value.replace(/\s+/g, ' '), maximum);
}

export function mergeRunTranscriptPage(page = {}, transcript = {}) {
  const messages = Array.isArray(transcript?.data) ? transcript.data : [];
  if (messages.length === 0) return page;
  const byTurn = new Map();
  messages.forEach((message) => {
    const turnID = text(message?.provider_turn_id);
    if (!turnID) return;
    const current = byTurn.get(turnID) || [];
    current.push(message);
    byTurn.set(turnID, current);
  });
  const turns = (Array.isArray(page?.data) ? page.data : []).map((turn) => {
    const supplemental = byTurn.get(text(turn?.id)) || [];
    byTurn.delete(text(turn?.id));
    const summary = supplemental.find(item => item.turn_summary);
    if (summary) return { ...turn, items: [summary], turn_summary: summary.turn_summary, status: summary.status || turn.status };
    return supplemental.length > 0 ? { ...turn, items: mergeTranscriptItems(turn?.items, supplemental) } : turn;
  });
  const missing = [...byTurn].sort((a, b) => text(a[1][0]?.created_at).localeCompare(text(b[1][0]?.created_at)));
  for (const [turnID, supplemental] of missing) turns.unshift({ id: turnID, items: supplemental, ...(supplemental[0]?.turn_summary ? { turn_summary: supplemental[0].turn_summary, status: supplemental[0].status } : {}) });
  return { ...page, data: turns };
}

function mergeTranscriptItems(items = [], supplemental = []) {
  const existing = Array.isArray(items) ? items : [];
  const supplementalIDs = new Set(supplemental.map((item) => text(item?.id)).filter(Boolean));
  const supplementalTexts = new Set(supplemental.map((item) => text(item?.text)).filter(Boolean));
  const users = existing.filter((item) => item?.type === 'userMessage');
  const remaining = existing.filter((item) => item?.type !== 'userMessage' &&
    !supplementalIDs.has(text(item?.id)) &&
    !(item?.type === 'agentMessage' && supplementalTexts.has(text(item?.text))));
  return [...users, ...supplemental, ...remaining];
}

export function runCostView(cost) {
  const usage = object(cost?.usage);
  const money = object(cost?.money);
  return {
    cachedInput: tokenValue(usage.cached_input_tokens),
    completeness: text(usage.completeness) || 'unavailable',
    completenessLabel: ({ complete: tx('s.runs.runDetailModel.1'), partial: tx('s.runs.runDetailModel.2') })[usage.completeness] || tx('s.runs.runDetailModel.3'),
    input: tokenValue(usage.input_tokens),
    money: moneyValue(money),
    output: tokenValue(usage.output_tokens),
    reasoning: tokenValue(usage.reasoning_output_tokens),
    total: tokenValue(usage.total_tokens),
  };
}

function tokenValue(value) {
  return Number.isFinite(value) && value >= 0 ? new Intl.NumberFormat('en-US').format(value) : '—';
}

function moneyValue(money) {
  const amountMicros = money.amount_micros;
  const currency = text(money.currency);
  if (!Number.isFinite(amountMicros) || !currency) return tx('s.runs.runDetailModel.4');
  return `${currency} ${(amountMicros / 1_000_000).toFixed(6)}`;
}

function truncate(value, maximum) {
  return value.length > maximum ? `${value.slice(0, Math.max(0, maximum - 1))}…` : value;
}

function jsonObject(value) {
  if (typeof value !== 'string') return object(value);
  try {
    return object(JSON.parse(value));
  } catch {
    return {};
  }
}

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function positiveInteger(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : 0;
}

function timestamp(value) {
  const parsed = Date.parse(text(value));
  return Number.isFinite(parsed) ? parsed : 0;
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}
