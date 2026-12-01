import { assistantApi } from '../api/assistant.js';
import { message } from '../store/toastStore';
import { CODEX_PROVIDER, importResultMessage } from './piSubscriptionLogin.js';
import { tx } from '../i18n/tx.js';

export async function loadPiCodexOAuthStatus(setOauthStatus, setOauthBusy) {
  setOauthBusy(true);
  try {
    setOauthStatus(await assistantApi.getPiCodexOAuthStatus());
  } catch (err) {
    message.error(err.message || tx('s.piAgentOAuthActions.1'));
  } finally {
    setOauthBusy(false);
  }
}

/** 读某个订阅登录 provider 的状态；`setStatusFor(provider, status)` 由 state 决定写到哪里。 */
export async function loadPiOAuthStatus(providerId, setStatusFor, setOauthBusy) {
  if (!providerId) return;
  setOauthBusy(true);
  try {
    setStatusFor(providerId, await assistantApi.getPiOAuthStatus(providerId));
  } catch (err) {
    message.error(err.message || tx('s.piAgentOAuthActions.2'));
  } finally {
    setOauthBusy(false);
  }
}

/** 发起订阅登录（interactive：链接、设备码、输入都由网页展示与回答）。 */
export async function startPiOAuthLogin(providerId, setStatusFor, setOauthBusy, setForm) {
  if (!providerId) return;
  setOauthBusy(true);
  try {
    const result = await assistantApi.startPiProviderOAuthLogin(providerId);
    setStatusFor(providerId, result);
    if (providerId === CODEX_PROVIDER && setForm) applyCodexOAuthPreset(setForm);
  } catch (err) {
    message.error(err.message || tx('s.piAgentOAuthActions.3'));
  } finally {
    setOauthBusy(false);
  }
}

/** 把用户的输入（授权码、回调 URL、选项）交给登录流程；输入不进本地状态以外的任何地方。 */
export async function respondPiOAuthPrompt(providerId, promptId, value, setStatusFor) {
  try {
    setStatusFor(providerId, await assistantApi.respondPiOAuthPrompt(providerId, promptId, value));
    return true;
  } catch (err) {
    message.error(err.message || tx('s.piAgentOAuthActions.4'));
    return false;
  }
}

export async function logoutPiOAuth(providerId, setStatusFor, setOauthBusy) {
  if (!providerId) return;
  setOauthBusy(true);
  try {
    setStatusFor(providerId, await assistantApi.logoutPiProviderOAuth(providerId));
    message.success(tx('s.piAgentOAuthActions.5'));
  } catch (err) {
    message.error(err.message || tx('s.piAgentOAuthActions.6'));
  } finally {
    setOauthBusy(false);
  }
}

export async function importLocalPiCredentials(setImporting) {
  setImporting(true);
  try {
    const result = await assistantApi.importLocalPiCredentials();
    message.success(importResultMessage(result));
    return result;
  } catch (err) {
    message.error(err.status === 403
      ? tx('s.piAgentOAuthActions.7')
      : err.message || tx('s.piAgentOAuthActions.8'));
    return null;
  } finally {
    setImporting(false);
  }
}

export async function copyOAuthUrl(url, label = tx('s.piAgentOAuthActions.9')) {
  if (!url) return message.error(tx('s.piAgentOAuthActions.10', { label }));
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
    return message.error(tx('s.piAgentOAuthActions.11', { label }));
  }
  try {
    await navigator.clipboard.writeText(url);
    message.success(tx('s.piAgentOAuthActions.12', { label }));
  } catch (err) {
    message.error(err.message || tx('s.piAgentOAuthActions.13', { label }));
  }
}

function applyCodexOAuthPreset(setForm) {
  setForm((current) => ({
    ...current,
    api: 'openai-codex-responses',
    apiKey: '',
    baseUrl: '',
    modelId: current.modelId || 'gpt-5.4',
    modelProvider: 'openai-codex',
    credentialSource: 'stored'
  }));
}

export function openOAuthUrl(url) {
  if (!url || typeof window === 'undefined') return;
  window.open(url, '_blank', 'noopener,noreferrer');
}

export async function loadPiPromptSummary(setPromptSummary, setPromptSummaryLoading) {
  setPromptSummaryLoading(true);
  try {
    setPromptSummary(await assistantApi.getPiSupervisorRuntimePrompt());
  } catch (err) {
    message.error(err.message || tx('s.piAgentOAuthActions.14'));
  } finally {
    setPromptSummaryLoading(false);
  }
}
