import { connectorsApi } from '../../api/connectors.js';
import { tx } from '../../i18n/tx.js';

const CHANNEL_LABELS = { feishu: tx('s.contact.contactTargets.1'), telegram: 'Telegram' };

export function contactTargetKey(channel, chatId) {
  return channel && chatId ? JSON.stringify([channel, chatId]) : '';
}

export function contactTargetLabel(channel, chatId) {
  const id = String(chatId || '').trim();
  const masked = id.length > 8 ? `${id.slice(0, 3)}…${id.slice(-4)}` : `…${id.slice(-1)}`;
  return `${CHANNEL_LABELS[channel] || channel} · ${masked}`;
}

/** 默认目标只提供候选，不自动选中，也不从白名单推导本人身份。 */
export function contactTargetCandidate(channel, settings) {
  const chatId = String(settings?.default_chat_id || '').trim();
  if (!settings?.enabled || settings?.status !== 'configured' || !chatId) return null;
  return { key: contactTargetKey(channel, chatId), channel, chatId, label: contactTargetLabel(channel, chatId) };
}

export async function loadContactCandidates(api = connectorsApi) {
  const channels = ['feishu', 'telegram'];
  const results = await Promise.allSettled([api.getFeishuSettings(), api.getTelegramSettings()]);
  const candidates = [];
  const notices = [];
  results.forEach((result, index) => {
    const channel = channels[index];
    if (result.status === 'rejected') {
      notices.push(tx('s.contact.contactTargets.2', { value: CHANNEL_LABELS[channel] }));
      return;
    }
    const candidate = contactTargetCandidate(channel, result.value);
    if (candidate) candidates.push(candidate);
    else if (result.value?.enabled && result.value?.default_user_id && !result.value?.default_chat_id) {
      notices.push(tx('s.contact.contactTargets.3', { value: CHANNEL_LABELS[channel] }));
    }
  });
  return { candidates, notices };
}

export function testDeliveryMessage(status) {
  if (status === 'queued') return tx('s.contact.contactTargets.4');
  if (status === 'sent') return tx('s.contact.contactTargets.5');
  return tx('s.contact.contactTargets.7', { value: status || tx('s.contact.contactTargets.6') });
}
