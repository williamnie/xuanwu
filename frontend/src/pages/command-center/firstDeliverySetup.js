import { tx } from '../../i18n/tx.js';
// App owns one promise for the page lifetime, including effect replay and a
// return from task detail. Refreshing status must not repeat this audited test.
export function createFirstDeliveryConnectionCheck(api) {
  let pending;
  const check = () => {
    pending ||= checkSavedConnection(api).catch(() => ({ ok: false, message: tx('s.command-center.firstDeliverySetup.1') }));
    return pending;
  };
  check.remember = result => { pending = Promise.resolve(result); };
  return check;
}

async function checkSavedConnection(api) {
  const [supervisor, settings] = await Promise.all([api.getPiSupervisor(), api.getPiProviderSettings()]);
  if (!supervisor?.enabled || !supervisor.model_provider || !supervisor.model_id) return null;
  const provider = settings?.providers?.find(item => item.id === supervisor.model_provider);
  const oauth = supervisor.model_provider === 'openai-codex' || provider?.api === 'openai-codex-responses';
  // TD-8：默认模型用的是其他服务商的订阅登录（没有模型连接配置）时，看该服务商的登录状态，按订阅连接测试。
  if (!oauth && !provider) {
    const status = await readOAuthStatus(api, supervisor.model_provider);
    if (!status?.configured) return null;
    return api.testPiProviderConnection(supervisor.model_provider, { auth: 'oauth', api: 'pi-oauth', base_url: '', models: supervisor.model_id, user_agent: '' });
  }
  if (oauth) {
    const status = await api.getPiCodexOAuthStatus();
    if (supervisor.credential_source === 'codex_login' ? !status?.codex_login?.available : !status?.pi_oauth?.configured) return null;
  } else if (!provider?.base_url || !provider.api_key_configured) return null;
  return api.testPiProviderConnection(supervisor.model_provider, {
    api: oauth ? 'openai-codex-responses' : provider.api,
    base_url: provider?.base_url || '',
    models: supervisor.model_id,
    user_agent: provider?.user_agent || '',
  });
}

async function readOAuthStatus(api, provider) {
  try {
    return api.getPiOAuthStatus ? await api.getPiOAuthStatus(provider) : null;
  } catch {
    return null;
  }
}
