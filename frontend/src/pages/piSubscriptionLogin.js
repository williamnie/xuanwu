import { tx } from '../i18n/tx.js';
// TD-8 L4：Pi SDK 各家 provider 的订阅登录（OAuth）。
// openai-codex 沿用原有的 `openai-codex-responses` 连接（保留"复用 Codex 登录"）；
// 其他 provider 的订阅连接用 `pi-oauth` 标记：凭据在玄武自己的 auth.json，模型取 SDK 内置目录，不写模型连接配置。

export const CODEX_OAUTH_API = 'openai-codex-responses';
export const GENERIC_OAUTH_API = 'pi-oauth';
export const CODEX_PROVIDER = 'openai-codex';

export const isOAuthApi = api => api === CODEX_OAUTH_API || api === GENERIC_OAUTH_API;

/** 当前表单选中的订阅登录 provider（不是订阅连接时为空）。 */
export function subscriptionProviderForForm(form) {
  if (form.api === CODEX_OAUTH_API) return CODEX_PROVIDER;
  if (form.api === GENERIC_OAUTH_API) return form.modelProvider;
  return '';
}

/** 切到某个非 Codex 的订阅登录 provider；同一 provider 时保留已选模型。 */
export function subscriptionForm(form, providerId) {
  return {
    ...form,
    api: GENERIC_OAUTH_API,
    apiKey: '',
    baseUrl: '',
    credentialSource: 'stored',
    modelId: form.modelProvider === providerId ? form.modelId : '',
    modelProvider: providerId,
    userAgent: '',
  };
}

/** 订阅凭据是否就绪：Codex 看原有状态（含复用 Codex 登录），其他 provider 看各自状态。 */
export function subscriptionConfigured(providerId, codexStatus, statuses = {}) {
  if (providerId === CODEX_PROVIDER) return Boolean(codexStatus?.pi_oauth?.configured ?? codexStatus?.configured);
  return Boolean(statuses[providerId]?.configured);
}

export function oauthLifecycle(status) {
  return status?.status || status?.pi_oauth?.status || 'idle';
}

/** 把登录会话的事件整理成网页要展示的三样：最新授权链接、最新设备码、最新进度。 */
export function loginInteraction(status) {
  const events = Array.isArray(status?.events) ? status.events : [];
  const last = type => [...events].reverse().find(event => event?.type === type);
  const link = last('auth_url');
  const device = last('device_code');
  const progress = [...events].reverse().find(event => event?.type === 'progress' || event?.type === 'info');
  return {
    authUrl: link?.url || status?.auth_url || '',
    instructions: link?.instructions || status?.instructions || '',
    deviceCode: device ? { userCode: device.userCode, verificationUri: device.verificationUri } : null,
    progress: progress?.message || '',
    prompt: status?.status === 'pending' ? status?.prompt || null : null,
  };
}

export function subscriptionStatusLabel(status, configured) {
  const lifecycle = oauthLifecycle(status);
  if (lifecycle === 'pending') return { tone: 'pending', text: tx('s.piSubscriptionLogin.1') };
  if (lifecycle === 'error') return { tone: 'error', text: tx('s.piSubscriptionLogin.2') };
  return configured ? { tone: 'ready', text: tx('s.piSubscriptionLogin.3') } : { tone: 'idle', text: tx('s.piSubscriptionLogin.4') };
}

export function importResultMessage(result) {
  const imported = result?.imported || [];
  const skipped = result?.skipped || [];
  if (imported.length === 0 && skipped.length === 0) return tx('s.piSubscriptionLogin.5');
  const parts = [];
  if (imported.length) parts.push(tx('s.piSubscriptionLogin.7', { value: imported.join(tx('s.piSubscriptionLogin.6')) }));
  if (skipped.length) parts.push(tx('s.piSubscriptionLogin.8', { value: skipped.join(tx('s.piSubscriptionLogin.6')) }));
  return parts.join(tx('s.piSubscriptionLogin.9'));
}
