import { tx } from '../../i18n/tx.js';
export const INTERRUPT_STATUS_PENDING = 'pending';
export const INTERRUPT_STATUS_DONE = 'done';
export const INTERRUPT_STATUS_ERROR = 'error';

export function isInterruptPendingForSession(interruptState, sessionId) {
  return interruptState?.sessionId === sessionId &&
    interruptState?.status === INTERRUPT_STATUS_PENDING;
}

export function interruptRequestNotice(sessionId, result = {}) {
  if (!result?.interrupted) {
    return {
      sessionId,
      status: INTERRUPT_STATUS_DONE,
      tone: 'info',
      text: tx('s.sessions.sessionInterrupt.1'),
    };
  }
  const issue = result.issue;
  const issueText = issue?.id ? tx('s.sessions.sessionInterrupt.3', { id: issue.id, value: issue.status || tx('s.sessions.sessionInterrupt.2') }) : '';
  return {
    sessionId,
    status: INTERRUPT_STATUS_PENDING,
    tone: 'info',
    text: tx('s.sessions.sessionInterrupt.4', { issueText }),
  };
}

export function interruptFailureNotice(sessionId, error) {
  return {
    sessionId,
    status: INTERRUPT_STATUS_ERROR,
    tone: 'error',
    text: tx('s.sessions.sessionInterrupt.6', { value: error?.message || tx('s.sessions.sessionInterrupt.5') }),
  };
}

export function interruptCompletionNotice(sessionId, event) {
  const kind = sessionStopKind(event);
  if (kind === 'error') {
    return {
      sessionId,
      status: INTERRUPT_STATUS_ERROR,
      tone: 'error',
      text: tx('s.sessions.sessionInterrupt.7', { eventErrorText: eventErrorText(event) }),
    };
  }
  if (kind === 'cancelled') {
    return {
      sessionId,
      status: INTERRUPT_STATUS_DONE,
      tone: 'success',
      text: tx('s.sessions.sessionInterrupt.8'),
    };
  }
  return {
    sessionId,
    status: INTERRUPT_STATUS_DONE,
    tone: 'success',
    text: tx('s.sessions.sessionInterrupt.9'),
  };
}

export function isSessionStopEvent(event) {
  return Boolean(sessionStopKind(event));
}

export function sessionStopKind(event) {
  const type = normalizeStatusValue(event?.agent_event_type);
  const method = normalizeStatusValue(event?.method || event?.raw_method);
  const status = normalizeStatusValue(event?.status);
  if (type === 'agent.error' || type === 'error' || type === 'provider.error' || method === 'error') return 'error';
  if (type === 'agent.turn.cancelled' || type === 'agent.turn.canceled') return 'cancelled';
  if (method === 'turn.cancelled' || method === 'turn.canceled') return 'cancelled';
  if (method === 'turn/cancelled' || method === 'turn/canceled') return 'cancelled';
  if (type === 'agent.turn.completed' || method === 'turn/completed') {
    return isCancelledStatus(status) ? 'cancelled' : 'completed';
  }
  if (type === 'done' || type === 'provider.completed') {
    return isCancelledStatus(status) ? 'cancelled' : 'completed';
  }
  return isCancelledStatus(status) && (type.startsWith('agent.turn.') || method.startsWith('turn/'))
    ? 'cancelled'
    : '';
}

function eventErrorText(event) {
  return event?.error || event?.text || payloadErrorText(event?.payload) || tx('s.sessions.sessionInterrupt.5');
}

function payloadErrorText(payload) {
  if (!payload || typeof payload !== 'string') return '';
  try {
    const parsed = JSON.parse(payload);
    return parsed?.error?.message || parsed?.error || '';
  } catch {
    return '';
  }
}

function isCancelledStatus(status) {
  return status === 'cancelled' || status === 'canceled';
}

function normalizeStatusValue(value) {
  return String(value || '').trim().toLowerCase().replaceAll('_', '-');
}
