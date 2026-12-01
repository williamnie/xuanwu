import { assistantApi } from '../api/assistant.js';
import { message } from '../store/toastStore';
import { providerPayload, supervisorPayload, formFromState } from './piAgentSettingsForm.js';
import { GENERIC_OAUTH_API } from './piSubscriptionLogin.js';
import { tx } from '../i18n/tx.js';

export async function savePiConnectionAndSupervisor({ form, setForm, setPromptSummary, setProviders, setSaving }) {
  if (!isValidForm(form)) return false;
  setSaving(true);
  let connectionSaved = false;
  try {
    const providerID = form.modelProvider.trim();
    // 订阅连接（非 Codex）没有模型连接配置：凭据在订阅登录里，模型取 SDK 目录，只需设为默认模型。
    if (form.api !== GENERIC_OAUTH_API) await assistantApi.updatePiProviderSettings(providerID, providerPayload(form));
    connectionSaved = true;
    await saveSupervisor(supervisorPayload(form));
    setPromptSummary(null);
    message.success(tx('s.piAgentSettingsPersistence.1'));
    await refreshAfterSave(setProviders, setForm);
    return true;
  } catch (err) {
    message.error(connectionSaved
      ? tx('s.piAgentSettingsPersistence.2')
      : err.message || tx('s.piAgentSettingsPersistence.3'));
    return false;
  } finally {
    setSaving(false);
  }
}

export async function savePiSupervisorSettings({ form, providers, setForm, setPromptSummary, setProviders, setSaving }) {
  if (!isValidAgentForm(form)) return;
  setSaving(true);
  try {
    await ensureSelectedProviderModel(form, providers);
    await saveSupervisor(supervisorPayload(form));
    message.success(tx('s.piAgentSettingsPersistence.4'));
    setPromptSummary(null);
    await refreshAfterSave(setProviders, setForm);
  } catch (err) {
    message.error(err.message || tx('s.piAgentSettingsPersistence.5'));
  } finally {
    setSaving(false);
  }
}

async function ensureSelectedProviderModel(form, providers) {
  const providerID = form.modelProvider.trim();
  const modelID = form.modelId.trim();
  const configured = providers.find((provider) => provider.id === providerID);
  if (form.api === GENERIC_OAUTH_API || configured?.models?.includes(modelID)) return;
  await assistantApi.updatePiProviderSettings(providerID, providerPayload(form));
}

async function saveSupervisor(payload) {
  return await assistantApi.updatePiSupervisor(payload);
}

export async function refreshAfterSave(setProviders, setForm) {
  const [supervisor, providerSettings, oauthProviders] = await Promise.all([
    assistantApi.getPiSupervisor(),
    assistantApi.getPiProviderSettings(),
    loadOAuthProviderList(),
  ]);
  const nextProviders = providerSettings?.providers || [];
  setProviders(nextProviders);
  setForm({ ...formFromState(supervisor, nextProviders, oauthProviders), apiKey: '' });
}

/** 订阅登录的 provider 列表；读不到时按空列表处理，不挡住其他设置。 */
export async function loadOAuthProviderList() {
  try {
    return (await assistantApi.getPiOAuthProviders())?.providers || [];
  } catch {
    return [];
  }
}

function isValidForm(form) {
  if (form.modelProvider.trim() && form.modelId.trim() && form.api.trim()) return true;
  message.error(tx('s.piAgentSettingsPersistence.6'));
  return false;
}

function isValidAgentForm(form) {
  if (form.modelProvider.trim() && form.modelId.trim()) return true;
  message.error(tx('s.piAgentSettingsPersistence.7'));
  return false;
}
