import { connectorsApi } from '../../api/connectors.js';

const CHANNEL_LABELS = { feishu: '飞书机器人', telegram: 'Telegram' };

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
      notices.push(`${CHANNEL_LABELS[channel]}会话暂时读取失败，可手动指定或稍后刷新。`);
      return;
    }
    const candidate = contactTargetCandidate(channel, result.value);
    if (candidate) candidates.push(candidate);
    else if (result.value?.enabled && result.value?.default_user_id && !result.value?.default_chat_id) {
      notices.push(`${CHANNEL_LABELS[channel]}当前只配置了用户收件人；请手动填写你与机器人的单聊会话 ID。`);
    }
  });
  return { candidates, notices };
}

export function testDeliveryMessage(status) {
  if (status === 'queued') return '测试消息已排队，等待送达';
  if (status === 'sent') return '测试消息已送达';
  return `测试消息未送达：${status || '未知'}`;
}
