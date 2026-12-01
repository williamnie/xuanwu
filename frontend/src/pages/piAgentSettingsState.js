import { credentialReady, sourceMatches } from './piCredentialSource.js';
import { assistantApi } from '../api/assistant.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { message } from '../store/toastStore';
import { clearFirstDeliveryConnectionTest } from '../utils/firstDeliveryConnection.js';
import { watchPiOAuthStatus } from './piOAuthStatusPolling.js';
import { DEFAULT_PI_AGENT_FORM, connectionFormForApi, availableProviderID, defaultBaseURL, providerModelOptions, codexLoginForm } from './piAgentSettingsForm.js';
import { loadPiSettings, discoverPiModels, testPiConnection, deletePiProviderConnection, selectConfiguredProvider } from './piAgentConnectionActions.js';
import { loadPiCodexOAuthStatus, loadPiOAuthStatus, startPiOAuthLogin, respondPiOAuthPrompt, copyOAuthUrl, logoutPiOAuth, openOAuthUrl, importLocalPiCredentials, loadPiPromptSummary } from './piAgentOAuthActions.js';
import { loadOAuthProviderList, savePiConnectionAndSupervisor, savePiSupervisorSettings } from './piAgentSettingsPersistence.js';
import { CODEX_PROVIDER, GENERIC_OAUTH_API, isOAuthApi, loginInteraction, subscriptionForm, subscriptionProviderForForm } from './piSubscriptionLogin.js';
import { tx } from '../i18n/tx.js';
export { DEFAULT_PI_AGENT_FORM } from './piAgentSettingsForm.js';

const CONNECTION_FIELDS = new Set(['api', 'apiKey', 'baseUrl', 'modelProvider', 'userAgent', 'credentialSource']);

export function usePiAgentSettingsState({ onboarding = false } = {}) {
  const connectionAttemptRef = useRef(0);
  const [connectionTest, setConnectionTest] = useState({ busy: false, providerId: '', result: null });
  const [deletingProviderId, setDeletingProviderId] = useState('');
  const [modelDiscovery, setModelDiscovery] = useState({ busy: false, providerId: '', result: null });
  const [providers, setProviders] = useState([]);
  const [providerCatalog, setProviderCatalog] = useState({ presets: [] });
  const [form, setForm] = useState(DEFAULT_PI_AGENT_FORM);
  const [loading, setLoading] = useState(true);
  const [oauthBusy, setOauthBusy] = useState(false);
  const [oauthStatus, setOauthStatus] = useState(null);
  const [oauthProviders, setOauthProviders] = useState([]);
  const [subscriptionStatuses, setSubscriptionStatuses] = useState({});
  const [importingLocalPi, setImportingLocalPi] = useState(false);
  const [promptSummary, setPromptSummary] = useState(null);
  const [promptSummaryLoading, setPromptSummaryLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const selectedProvider = useMemo(
    () => providers.find((provider) => provider.id === form.modelProvider),
    [form.modelProvider, providers]
  );
  const selectedPreset = useMemo(
    () => providerCatalog.presets.find((preset) => preset.id === form.modelProvider),
    [form.modelProvider, providerCatalog.presets]
  );
  const modelOptions = useMemo(
    () => providerModelOptions(form, modelDiscovery),
    [form, modelDiscovery]
  );
  const modelSelectAvailable = modelDiscovery.providerId === form.modelProvider && sourceMatches(form, modelDiscovery) && modelDiscovery.result?.ok === true;

  const invalidateConnectionTest = useCallback(() => {
    connectionAttemptRef.current += 1;
    clearFirstDeliveryConnectionTest();
    setConnectionTest({ busy: false, providerId: '', result: null });
  }, []);
  const loadSettings = useCallback(() => {
    invalidateConnectionTest();
    const attempt = connectionAttemptRef.current;
    loadPiSettings(setProviders, setProviderCatalog, setForm, setLoading, setPromptSummary, setModelDiscovery, setOauthStatus, onboarding, () => connectionAttemptRef.current === attempt, setOauthProviders);
  }, [invalidateConnectionTest, onboarding]);
  // Codex 的登录状态沿用 oauthStatus（含"复用 Codex 登录"信息）；其他 provider 各自存一份。
  const setStatusFor = useCallback((providerId, status) => {
    if (providerId === CODEX_PROVIDER) setOauthStatus((current) => ({ ...current, ...status }));
    else setSubscriptionStatuses((current) => ({ ...current, [providerId]: status }));
  }, []);
  const subscriptionProvider = subscriptionProviderForForm(form) || CODEX_PROVIDER;
  const subscriptionStatus = subscriptionProvider === CODEX_PROVIDER ? oauthStatus : subscriptionStatuses[subscriptionProvider] || null;
  const loadOAuthStatus = () => subscriptionProvider === CODEX_PROVIDER
    ? loadPiCodexOAuthStatus(setOauthStatus, setOauthBusy)
    : loadPiOAuthStatus(subscriptionProvider, setStatusFor, setOauthBusy);
  const loadPromptSummary = () => loadPiPromptSummary(setPromptSummary, setPromptSummaryLoading);
  const updateField = (key, value) => {
    if (key === 'instructions') setPromptSummary(null);
    if (key === 'modelId') invalidateConnectionTest();
    if (CONNECTION_FIELDS.has(key)) {
      invalidateConnectionTest();
      setModelDiscovery({ busy: false, providerId: '', result: null });
    }
    setForm((current) => ({ ...current, [key]: value }));
  };
  const selectProviderPreset = (preset) => {
    invalidateConnectionTest();
    setModelDiscovery({ busy: false, providerId: '', result: null });
    const configured = providers.find((provider) => provider.id === preset.id);
    const next = {
      ...form,
      api: configured?.api || preset.api,
      apiKey: '',
      baseUrl: configured?.base_url || preset.base_url,
      modelId: form.modelProvider === preset.id
        ? form.modelId
        : configured?.models?.[0] || preset.recommended_model,
      modelProvider: preset.id,
      credentialSource: 'stored'
    };
    setForm(next);
  };
  const selectApiProtocol = (api) => {
    invalidateConnectionTest();
    setModelDiscovery({ busy: false, providerId: '', result: null });
    setForm(connectionFormForApi(api, form, providers, providerCatalog.presets));
  };
  const startNewApiConnection = () => {
    const api = isOAuthApi(form.api) ? 'openai-responses' : form.api;
    invalidateConnectionTest();
    setModelDiscovery({ busy: false, providerId: '', result: null });
    setForm((current) => ({
      ...current,
      api,
      apiKey: '',
      baseUrl: defaultBaseURL(api),
      modelId: '',
      modelProvider: availableProviderID(api, providers),
      userAgent: ''
    }));
  };
  const selectApiMode = () => selectApiProtocol(isOAuthApi(form.api) ? 'openai-responses' : form.api);
  const selectOAuthMode = () => {
    const preset = providerCatalog.presets.find((item) => item.auth === 'oauth');
    if (!preset) return message.error(tx('s.piAgentSettingsState.1'));
    selectProviderPreset(preset);
  };
  /** 订阅登录里换 provider：Codex 用原有预设，其他 provider 切到 `pi-oauth` 连接并读它的登录状态。 */
  const selectSubscriptionProvider = (providerId) => {
    if (!providerId) return;
    if (providerId === CODEX_PROVIDER) return selectOAuthMode();
    invalidateConnectionTest();
    setModelDiscovery({ busy: false, providerId: '', result: null });
    const next = subscriptionForm(form, providerId);
    setForm(next);
    void loadPiOAuthStatus(providerId, setStatusFor, setOauthBusy);
    const attempt = connectionAttemptRef.current;
    if (oauthProviders.some((item) => item.id === providerId && item.configured)) {
      void discoverPiModels(next, setModelDiscovery, () => connectionAttemptRef.current === attempt);
    }
  };
  const selectCodexLogin = () => {
    if (!oauthStatus?.codex_login?.available) return;
    invalidateConnectionTest();
    setModelDiscovery({ busy: false, providerId: '', result: null });
    setForm(current => codexLoginForm(current));
  };
  const discoverModels = () => {
    invalidateConnectionTest();
    const attempt = connectionAttemptRef.current;
    return discoverPiModels(form, setModelDiscovery, () => connectionAttemptRef.current === attempt, true);
  };
  const deleteProviderConnection = (providerId) => {
    invalidateConnectionTest();
    return deletePiProviderConnection({
      providerId,
      setConnectionTest,
      setDeletingProviderId,
      setForm,
      setModelDiscovery,
      setOauthBusy,
      setOauthStatus,
      setProviders
    });
  };
  const handleConnectionApply = () => {
    if (isOAuthApi(form.api) && !credentialReady(form, oauthStatus, subscriptionStatuses)) return Promise.resolve(false);
    return savePiConnectionAndSupervisor({ form, setForm, setPromptSummary, setProviders, setSaving });
  };
  const handleAgentSave = () => {
    if (isOAuthApi(form.api) && !credentialReady(form, oauthStatus, subscriptionStatuses)) return Promise.resolve(false);
    return savePiSupervisorSettings({ form, providers, setForm, setPromptSummary, setProviders, setSaving });
  };
  const selectModelProvider = (providerId) => {
    invalidateConnectionTest();
    const attempt = connectionAttemptRef.current;
    return selectConfiguredProvider(providerId, form, providers, providerCatalog.presets, setForm, setConnectionTest, setModelDiscovery, () => connectionAttemptRef.current === attempt);
  };
  const testConnection = () => {
    const attempt = ++connectionAttemptRef.current;
    return testPiConnection(form, setConnectionTest, setModelDiscovery, () => connectionAttemptRef.current === attempt);
  };
  const startSubscriptionLogin = () => {
    invalidateConnectionTest();
    return startPiOAuthLogin(subscriptionProvider, setStatusFor, setOauthBusy, setForm);
  };
  const respondSubscriptionPrompt = (promptId, value) => respondPiOAuthPrompt(subscriptionProvider, promptId, value, setStatusFor);
  const interaction = loginInteraction(subscriptionStatus);
  const copySubscriptionUrl = () => copyOAuthUrl(interaction.authUrl);
  const openSubscriptionUrl = () => openOAuthUrl(interaction.authUrl);
  const copyDeviceCode = () => copyOAuthUrl(interaction.deviceCode?.userCode, tx('s.piAgentSettingsState.2'));
  const openDeviceVerification = () => openOAuthUrl(interaction.deviceCode?.verificationUri);
  const logoutSubscription = () => {
    invalidateConnectionTest();
    return logoutPiOAuth(subscriptionProvider, setStatusFor, setOauthBusy);
  };
  const reloadOAuthProviders = async () => setOauthProviders(await loadOAuthProviderList());
  const importLocalPi = async () => {
    const result = await importLocalPiCredentials(setImportingLocalPi);
    if (!result) return;
    await Promise.all([reloadOAuthProviders(), loadPiCodexOAuthStatus(setOauthStatus, setOauthBusy)]);
    if (form.api === GENERIC_OAUTH_API) await loadPiOAuthStatus(form.modelProvider, setStatusFor, setOauthBusy);
  };

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  const oauthLifecycle = oauthStatus?.status || oauthStatus?.pi_oauth?.status;
  const oauthStartedAt = oauthStatus?.started_at;
  useEffect(() => {
    if (oauthBusy || oauthLifecycle !== 'pending') return;
    return watchPiOAuthStatus({ readStatus: assistantApi.getPiCodexOAuthStatus, onStatus: setOauthStatus });
  }, [oauthBusy, oauthLifecycle, oauthStartedAt]);

  // 非 Codex 的订阅登录：进行中时轮询；登录成功后刷新 provider 列表并读取模型目录（每次登录只做一次）。
  const genericProvider = form.api === GENERIC_OAUTH_API ? form.modelProvider : '';
  const genericStatus = genericProvider ? subscriptionStatuses[genericProvider] : null;
  const genericLifecycle = genericStatus?.status;
  const genericStartedAt = genericStatus?.started_at;
  useEffect(() => {
    if (!genericProvider || oauthBusy || genericLifecycle !== 'pending') return;
    return watchPiOAuthStatus({
      readStatus: () => assistantApi.getPiOAuthStatus(genericProvider),
      onStatus: (status) => setStatusFor(genericProvider, status),
    });
  }, [genericProvider, genericLifecycle, genericStartedAt, oauthBusy, setStatusFor]);
  const completedLoginRef = useRef('');
  useEffect(() => {
    if (!genericProvider || genericLifecycle !== 'authenticated') return;
    const key = `${genericProvider}:${genericStartedAt || ''}`;
    if (completedLoginRef.current === key) return;
    completedLoginRef.current = key;
    void loadOAuthProviderList().then(setOauthProviders);
    void discoverPiModels(form, setModelDiscovery);
  }, [form, genericLifecycle, genericProvider, genericStartedAt]);

  return { connectionTest, deletingProviderId, form, importingLocalPi, interaction, loading, modelDiscovery, modelOptions, modelSelectAvailable, oauthBusy, oauthProviders, oauthStatus, promptSummary, promptSummaryLoading, providerCatalog, providers, saving, selectedPreset, selectedProvider, subscriptionProvider, subscriptionStatus, subscriptionStatuses,
    copyDeviceCode, copySubscriptionUrl, deleteProviderConnection, discoverModels, handleAgentSave, handleConnectionApply, importLocalPi, loadOAuthStatus, loadPromptSummary, loadSettings, logoutSubscription, openDeviceVerification, openSubscriptionUrl, respondSubscriptionPrompt, selectApiMode, selectApiProtocol, selectModelProvider, selectOAuthMode, selectCodexLogin, selectProviderPreset, selectSubscriptionProvider, startNewApiConnection, startSubscriptionLogin, testConnection, updateField };
}
