import { fetchEventSource } from '@microsoft/fetch-event-source';
import { authHeader } from './authToken.js';
import { apiUrl } from './base.js';
import { storedLanguage } from '../i18n/translations.js';
import { tx } from '../i18n/tx.js';

const TERMINAL_EVENTS = new Set(['completed', 'error', 'failed']);

export class PiConversationStreamError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'PiConversationStreamError';
    this.backgroundRunning = Boolean(options.backgroundRunning);
    this.kind = options.kind || 'stream';
    this.status = options.status || 0;
    this.turnId = options.turnId || '';
  }
}

export async function streamPiConversationMessage(id, message, options = {}) {
  const conversationId = String(id || '').trim();
  const signal = options.signal;
  let accepted = false;
  let terminal = null;
  let turnId = '';

  await fetchEventSource(apiUrl(`/api/pi/conversations/${encodeURIComponent(conversationId)}/messages`), {
    method: 'POST',
    headers: {
      accept: 'text/event-stream',
      'Content-Type': 'application/json',
      'X-Codex-Client': 'xuanwu-web',
      'Accept-Language': storedLanguage(),
      ...authHeader(),
      ...options.headers,
    },
    body: JSON.stringify(typeof message === 'string' ? { prompt: message } : message),
    signal,
    fetch: options.fetch,
    openWhenHidden: true,
    async onopen(response) {
      if (!response.ok) {
        throw new PiConversationStreamError(await responseErrorMessage(response), {
          kind: 'http',
          status: response.status,
        });
      }
      const contentType = response.headers.get('content-type') || '';
      if (!contentType.startsWith('text/event-stream')) {
        throw new PiConversationStreamError(tx('s.api.piConversationStream.1', { value: contentType || 'unknown content-type' }), {
          kind: 'protocol',
        });
      }
    },
    onmessage(messageEvent) {
      const event = String(messageEvent.event || '').trim();
      if (!event) return;
      const data = parseEventData(messageEvent.data, event);
      const eventConversationId = String(data.conversation_id || '');
      if (eventConversationId && eventConversationId !== conversationId) {
        throw new PiConversationStreamError(tx('s.api.piConversationStream.2'), { kind: 'protocol', turnId });
      }
      const eventTurnId = String(data.turn_id || messageEvent.id || '').trim();
      if (!eventTurnId) {
        throw new PiConversationStreamError(tx('s.api.piConversationStream.3', { event }), { kind: 'protocol', turnId });
      }
      if (turnId && eventTurnId !== turnId) {
        throw new PiConversationStreamError(tx('s.api.piConversationStream.4'), { kind: 'protocol', turnId });
      }
      turnId = eventTurnId;
      if (event === 'accepted') accepted = true;
      const normalized = { data, event, id: messageEvent.id || eventTurnId, turnId: eventTurnId };
      options.onEvent?.(normalized);
      if (TERMINAL_EVENTS.has(event)) terminal = normalized;
    },
    onclose() {
      if (!terminal && !signal?.aborted) {
        throw disconnectedError(accepted, turnId);
      }
    },
    onerror(error) {
      if (signal?.aborted) throw error;
      if (error instanceof PiConversationStreamError) throw error;
      throw disconnectedError(accepted, turnId, error);
    },
  });

  if (signal?.aborted) {
    return { status: 'aborted', turn_id: turnId };
  }
  if (!terminal) throw disconnectedError(accepted, turnId);
  if (terminal.event === 'completed') return terminal.data;
  throw providerError(terminal);
}

function parseEventData(value, event) {
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // Fall through to the protocol error below.
  }
  throw new PiConversationStreamError(tx('s.api.piConversationStream.5', { event }), { kind: 'protocol' });
}

function providerError(terminal) {
  const detail = terminal.data?.error;
  const message = typeof detail === 'string'
    ? detail
    : String(detail?.message || terminal.data?.message || tx('s.api.piConversationStream.6'));
  return new PiConversationStreamError(message, {
    kind: terminal.event === 'error' ? 'server' : 'provider',
    turnId: terminal.turnId,
  });
}

function disconnectedError(accepted, turnId, cause = null) {
  const message = accepted
    ? tx('s.api.piConversationStream.7')
    : tx('s.api.piConversationStream.8');
  const error = new PiConversationStreamError(message, {
    backgroundRunning: true,
    kind: 'disconnected',
    turnId,
  });
  if (cause) error.cause = cause;
  return error;
}

async function responseErrorMessage(response) {
  const text = await response.text();
  if (!text) return tx('s.api.piConversationStream.9', { status: response.status });
  try {
    const data = JSON.parse(text);
    return data.message || tx('s.api.piConversationStream.9', { status: response.status });
  } catch {
    return text;
  }
}
