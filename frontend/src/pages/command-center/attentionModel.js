import { getAppLocale, withAppTimeZone } from '../../utils/appTime.js';
import { tx } from '../../i18n/tx.js';


export function attentionActionPayload(item, action, { nonce = eventNonce(), occurredAt = new Date().toISOString() } = {}) {
  const payload = {
    audit: {
      actor: { id: 'frontend:user', kind: 'user' },
      correlation_id: `command-center:${item?.id || 'unknown'}`,
      event_id: `command-center:attention:${action}:${nonce}`,
      gate: { authority: 'human_approval', decision: 'allow', policy_ref: 'command-center:human-attention-action' },
      occurred_at: occurredAt,
      reason: `Dashboard user requested Attention ${action}`,
    },
    expected_revision: Number(item?.revision || 0),
  };
  if (action === 'snooze') payload.snoozed_until = new Date(new Date(occurredAt).getTime() + 60 * 60 * 1000).toISOString();
  return payload;
}

export function attentionView(item, now = new Date()) {
  const snoozed = item?.snoozed_until && new Date(item.snoozed_until).getTime() > now.getTime();
  return {
    actionLabel: item?.next_action || tx('s.command-center.attentionModel.1'),
    canAcknowledge: item?.status === 'open' || item?.status === 'waiting',
    canSnooze: item?.status === 'open' || item?.status === 'acknowledged',
    statusLabel: snoozed ? tx('s.command-center.attentionModel.2', { value: new Date(item.snoozed_until).toLocaleTimeString(getAppLocale(), withAppTimeZone({ hour12: false })) }) : statusLabel(item?.status),
    tone: item?.priority || 'p3',
    typeLabel: typeLabel(item?.type),
  };
}

function statusLabel(status) {
  return ({ acknowledged: tx('s.command-center.attentionModel.3'), open: tx('s.command-center.attentionModel.4'), waiting: tx('s.command-center.attentionModel.5') })[status] || tx('s.command-center.attentionModel.4');
}

function typeLabel(type) {
  return ({
    approval_required: tx('s.command-center.attentionModel.6'),
    blocker: tx('s.command-center.attentionModel.7'),
    connection_issue: tx('s.command-center.attentionModel.8'),
    failure: tx('s.command-center.attentionModel.9'),
    input_required: tx('s.command-center.attentionModel.10'),
    verification_required: tx('s.command-center.attentionModel.11'),
  })[type] || tx('s.command-center.attentionModel.12');
}

function eventNonce() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}
