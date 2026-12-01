import { tx } from '../i18n/tx.js';
// 通知方式主选项只有“及时 / 汇总 / 安静”；“详细”显示为“及时”下的开关，提交时仍写原来的 normal / verbose。
// 未知的旧值原样保留，直到用户主动改选。
const NOTIFICATION_CHOICES = { digest: 'digest', normal: 'timely', quiet: 'quiet', verbose: 'timely' };

export function notificationModeChoice(mode) {
  return NOTIFICATION_CHOICES[mode] || 'legacy';
}

export function notificationModeValue(choice, { currentMode = 'normal', includeProgress = false } = {}) {
  if (choice === 'timely') return includeProgress ? 'verbose' : 'normal';
  if (choice === 'digest' || choice === 'quiet') return choice;
  return currentMode;
}

export function buildNotificationPreferencePayload(form) {
  return {
    digest_policy: form.digestPolicy || {},
    mode: form.mode,
    notify_on: form.notifyOn,
    policy_kind: 'user_preference',
    scope: 'global',
    source_message_id: 'settings:notifications',
  };
}

export function connectorPermissionRows(connectors) {
  return (Array.isArray(connectors) ? connectors : []).flatMap(connector => (
    Array.isArray(connector.permissions) ? connector.permissions.map(permission => ({
      authorization: permission.authorization || 'unknown',
      capabilityID: permission.capability_id || 'unknown',
      connectorID: connector.id || 'connector',
      connectorLabel: connector.label || connector.id || 'Connector',
      direction: permission.direction || 'unknown',
    })) : []
  ));
}

export function configureGuide(connector) {
  const id = String(connector?.id || '');
  const refs = (connector?.secret_refs || []).map(item => item.ref).filter(Boolean).join(' · ');
  if (id === 'feishu') return {
    title: tx('s.settingsProductModels.1'),
    body: tx('s.settingsProductModels.2'), refs,
  };
  if (id === 'telegram') return {
    title: tx('s.settingsProductModels.3'),
    body: tx('s.settingsProductModels.4'), refs,
  };
  if (id === 'webhook') return { title: tx('s.settingsProductModels.5'), body: tx('s.settingsProductModels.6'), refs };
  if (id.endsWith('-events')) return { title: tx('s.settingsProductModels.7'), body: tx('s.settingsProductModels.8'), refs };
  if (id.endsWith('-issues')) return { title: tx('s.settingsProductModels.9'), body: tx('s.settingsProductModels.10'), refs };
  return { title: tx('s.settingsProductModels.11'), body: tx('s.settingsProductModels.12'), refs };
}
