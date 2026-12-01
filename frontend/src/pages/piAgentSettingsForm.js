import { sourceForForm, sourceMatches } from './piCredentialSource.js';
import { GENERIC_OAUTH_API, isOAuthApi } from './piSubscriptionLogin.js';
import { tx } from '../i18n/tx.js';

export const DEFAULT_PI_AGENT_FORM = {
  api: 'openai-responses',
  apiKey: '',
  baseUrl: 'https://api.openai.com/v1',
  credentialSource: 'stored',
  enabled: true,
  instructions: tx('s.piAgentSettingsForm.1'),
  modelId: 'gpt-5.4',
  modelProvider: 'openai',
  thinkingLevel: 'medium',
  userAgent: ''
};

export function connectionFormForApi(api, form, providers, presets) {
  const currentSaved = providers.some((provider) => provider.id === form.modelProvider);
  const currentUnsaved = !isOAuthApi(form.api) && !currentSaved;
  const providerID = currentUnsaved ? availableProviderID(api, providers) : providerIDForApi(api);
  const configured = currentUnsaved
    ? undefined
    : providers.find((provider) => provider.id === providerID)
      || providers.find((provider) => provider.api === api && provider.id !== 'openai-codex');
  const preset = presets.find((item) => item.auth !== 'oauth' && item.api === api)
    || presets.find((item) => item.id === providerID);
  const nextProviderID = currentUnsaved ? providerID : configured?.id || preset?.id || providerID;
  const sameConnection = form.modelProvider === nextProviderID;
  return {
    ...form,
    api,
    apiKey: '',
    baseUrl: sameConnection
      ? form.baseUrl
      : configured?.base_url || preset?.base_url || defaultBaseURL(api),
    modelId: sameConnection
      ? form.modelId
      : configured?.models?.[0] || preset?.recommended_model || '',
    modelProvider: nextProviderID,
    userAgent: configured?.user_agent || ''
  };
}

export function availableProviderID(api, providers) {
  const base = providerIDForApi(api);
  const used = new Set(providers.map((provider) => provider.id));
  if (!used.has(base)) return base;
  let index = 2;
  while (used.has(`${base}-${index}`)) index += 1;
  return `${base}-${index}`;
}

function providerIDForApi(api) {
  if (api === 'anthropic') return 'anthropic';
  if (api === 'google') return 'google';
  return 'openai';
}

export function defaultBaseURL(api) {
  if (api === 'anthropic') return 'https://api.anthropic.com/v1';
  if (api === 'google') return 'https://generativelanguage.googleapis.com/v1beta';
  return 'https://api.openai.com/v1';
}

export function providerPayload(form) {
  return {
    ...(form.api === GENERIC_OAUTH_API ? { auth: 'oauth' } : {}),
    api: form.api.trim(),
    api_key: form.apiKey.trim(),
    base_url: form.baseUrl.trim(),
    models: form.modelId.trim(),
    user_agent: form.userAgent.trim()
  };
}

export function supervisorPayload(form) {
  return {
    credential_source: sourceForForm(form),
    model_provider: form.modelProvider.trim(),
    model_id: form.modelId.trim(),
    thinking_level: form.thinkingLevel,
    instructions: form.instructions,
    enabled: form.enabled
  };
}

/** `oauthProviders`：支持订阅登录的 provider；默认模型用的是没有模型连接配置的订阅 provider 时，表单是 `pi-oauth`。 */
export function formFromState(supervisor, providers, oauthProviders = []) {
  if (!supervisor) return DEFAULT_PI_AGENT_FORM;
  const provider = providers.find((item) => item.id === supervisor.model_provider);
  const subscription = !provider && supervisor.model_provider !== 'openai-codex'
    && oauthProviders.some((item) => item.id === supervisor.model_provider);
  return {
    ...DEFAULT_PI_AGENT_FORM,
    credentialSource: supervisor.credential_source || 'stored',
    api: provider?.api || (supervisor.model_provider === 'openai-codex' ? 'openai-codex-responses' : subscription ? GENERIC_OAUTH_API : DEFAULT_PI_AGENT_FORM.api),
    apiKey: '',
    baseUrl: subscription ? '' : provider?.base_url || DEFAULT_PI_AGENT_FORM.baseUrl,
    enabled: supervisor.enabled === 1,
    instructions: normalizedInstructions(supervisor.instructions),
    modelId: supervisor.model_id || provider?.models?.[0] || DEFAULT_PI_AGENT_FORM.modelId,
    modelProvider: supervisor.model_provider || DEFAULT_PI_AGENT_FORM.modelProvider,
                  thinkingLevel: supervisor.thinking_level || DEFAULT_PI_AGENT_FORM.thinkingLevel,
    userAgent: provider?.user_agent || ''
  };
}

export function providerModelOptions(form, modelDiscovery) {
  const discovered = modelDiscovery.providerId === form.modelProvider && sourceMatches(form, modelDiscovery) && modelDiscovery.result?.ok
    ? modelDiscovery.result.models || []
    : [];
  return [...new Set([form.modelId, ...discovered].filter(Boolean))];
}

function normalizedInstructions(instructions) {
  const value = String(instructions || '').trim();
  if (!value) return DEFAULT_PI_AGENT_FORM.instructions;
  return instructions;
}

export function codexLoginForm(form) {
  return { ...form, api: 'openai-codex-responses', apiKey: '', baseUrl: '',
    credentialSource: 'codex_login', modelProvider: 'openai-codex' };
}
