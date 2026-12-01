import { CodexLoginReuse } from '../PiAgentSettingsPanel.jsx';
import { credentialReady as oauthCredentialReady, sourceForForm, sourceMatches } from '../piCredentialSource.js';
import { useI18n } from '../../i18n/context.js';
import { CheckCircle2, Loader2, Save, XCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { usePiAgentSettingsState } from '../piAgentSettingsState.js';
import { SubscriptionLoginPanel } from '../PiSubscriptionLoginPanel.jsx';
import { isOAuthApi } from '../piSubscriptionLogin.js';
import './OnboardingSupervisorConnection.css';
import { tx } from '../../i18n/tx.js';

const OPENAI_PROTOCOLS = new Set(['openai-responses', 'openai-completions']);

export default function OnboardingSupervisorConnection({ onComplete }) {
  const state = usePiAgentSettingsState({ onboarding: true });
  const { t } = useI18n();
  const reuse = sourceForForm(state.form) === 'codex_login';
  const codexAvailable = state.oauthStatus?.codex_login?.available === true;
  const [keyVisible, setKeyVisible] = useState(false);
  const [otherWays, setOtherWays] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const oauthMode = isOAuthApi(state.form.api);
  const openAICompatible = OPENAI_PROTOCOLS.has(state.form.api);
  const apiSupported = openAICompatible || state.form.api === 'anthropic';
  const activeTest = state.connectionTest.providerId === state.form.modelProvider && sourceMatches(state.form, state.connectionTest)
    ? state.connectionTest
    : null;
  const tested = activeTest?.result?.ok === true;
  const oauthConfigured = oauthCredentialReady(state.form, state.oauthStatus, state.subscriptionStatuses);
  const credentialReady = oauthMode
    ? oauthConfigured
    : Boolean(apiSupported && state.form.baseUrl.trim() && (state.form.apiKey.trim() || state.selectedProvider?.api_key_configured));
  // 本机登录过 Codex：只给一个按钮；别的方式收起来，需要时再展开。
  const quick = codexAvailable && reuse && !otherWays;

  // 没有 Codex 登录、也没存过 API Key 的新用户：先给订阅账号登录（ChatGPT / Claude），比找 API Key 容易。
  const defaulted = useRef(false);
  useEffect(() => {
    if (state.loading || defaulted.current) return;
    defaulted.current = true;
    if (!codexAvailable && !oauthMode && !state.selectedProvider?.api_key_configured) state.selectOAuthMode();
  }, [codexAvailable, oauthMode, state]);

  // 「连接并继续」= 测试 → 没选模型时取远端目录第一个 → 保存。测试结果要等下一次渲染才进 state，所以在这里接着走。
  useEffect(() => {
    if (!connecting || !tested || state.saving) return;
    if (!state.form.modelId && state.modelOptions[0]) {
      state.updateField('modelId', state.modelOptions[0]);
      void state.testConnection().then(result => { if (!result?.ok) setConnecting(false); });
      return;
    }
    setConnecting(false);
    void (async () => { if (await state.handleConnectionApply()) await onComplete(); })();
  }, [connecting, onComplete, state, tested]);

  if (state.loading) {
    return <div className="first-delivery-inline-loading"><Loader2 className="spin-animation" size={14} /> {tx('s.command-center.OnboardingSupervisorConnection.1')}</div>;
  }

  const connect = async () => {
    setConnecting(true);
    const result = await state.testConnection();
    if (!result?.ok) setConnecting(false);
  };
  const busy = connecting || activeTest?.busy || state.saving;
  const primary = (
    <button className="btn btn-primary" disabled={!credentialReady || busy} onClick={connect} type="button">
      {busy ? <Loader2 className="spin-animation" size={14} /> : <Save size={14} />} {busy ? tx('s.command-center.OnboardingSupervisorConnection.2') : tx('s.command-center.OnboardingSupervisorConnection.3')}
    </button>
  );

  if (quick) {
    return (
      <div className="first-delivery-supervisor">
        <section className="first-delivery-connection-flow">
          <p className="first-delivery-flow-note">{tx('s.command-center.OnboardingSupervisorConnection.4')}</p>
        </section>
        {activeTest?.result && !tested ? <ConnectionResult result={activeTest.result} /> : null}
        <footer className="first-delivery-connection-actions">
          <button className="onboarding-link" onClick={() => setOtherWays(true)} type="button">{tx('s.command-center.OnboardingSupervisorConnection.5')}</button>
          <div>{primary}</div>
        </footer>
      </div>
    );
  }

  return (
    <div className="first-delivery-supervisor">
      <nav aria-label={tx('s.command-center.OnboardingSupervisorConnection.6')} className="first-delivery-mode-tabs">
        <button aria-pressed={oauthMode && !reuse} className={oauthMode && !reuse ? 'active' : ''} onClick={state.selectOAuthMode} type="button"><span>OA</span>{t('credential.storedLogin')}</button>
        <button aria-pressed={!oauthMode} className={!oauthMode ? 'active' : ''} onClick={state.selectApiMode} type="button"><span>API</span> API Key</button>
        {codexAvailable || reuse ? <button aria-pressed={reuse} className={reuse ? 'active' : ''} onClick={state.selectCodexLogin} type="button"><span>CL</span>{t('credential.reuse')}</button> : null}
      </nav>

      {oauthMode ? (
        reuse ? <CodexLoginReuse state={state} /> : <section className="first-delivery-connection-flow"><SubscriptionLoginPanel showLocalImport={false} state={state} /></section>
      ) : (
        <ApiFlow apiSupported={apiSupported} keyVisible={keyVisible} openAICompatible={openAICompatible} setKeyVisible={setKeyVisible} state={state} />
      )}

      <details className="first-delivery-model-row">
        <summary>{tx('s.command-center.OnboardingSupervisorConnection.7')}{state.form.modelId || tx('s.command-center.OnboardingSupervisorConnection.8')}</summary>
        <label>
          <span>MODEL</span>
          {state.modelSelectAvailable ? (
            <select className="form-control" onChange={event => state.updateField('modelId', event.target.value)} value={state.form.modelId}>
              {state.modelOptions.map(model => <option key={model} value={model}>{model}</option>)}
            </select>
          ) : (
            <input className="form-control" onChange={event => state.updateField('modelId', event.target.value)} placeholder={tx('s.command-center.OnboardingSupervisorConnection.9')} value={state.form.modelId} />
          )}
        </label>
      </details>

      {activeTest?.result && !tested ? <ConnectionResult result={activeTest.result} /> : null}

      <footer className="first-delivery-connection-actions">
        <p>{t('credential.onboardingNote')}</p>
        <div>{primary}</div>
      </footer>
    </div>
  );
}

function ApiFlow({ apiSupported, keyVisible, openAICompatible, setKeyVisible, state }) {
  const configured = Boolean(state.selectedProvider?.api_key_configured);
  const selectOpenAI = () => state.selectApiProtocol(openAICompatible ? state.form.api : 'openai-responses');
  return (
    <section className="first-delivery-connection-flow">
      <div aria-label={tx('s.command-center.OnboardingSupervisorConnection.10')} className="first-delivery-provider-tabs">
        <button aria-pressed={openAICompatible} className={openAICompatible ? 'active' : ''} onClick={selectOpenAI} type="button">OPENAI-COMPATIBLE API</button>
        <button aria-pressed={state.form.api === 'anthropic'} className={state.form.api === 'anthropic' ? 'active' : ''} onClick={() => state.selectApiProtocol('anthropic')} type="button">ANTHROPIC-COMPATIBLE API</button>
      </div>
      {!apiSupported ? (
        <div className="first-delivery-unsupported-protocol" role="status">{tx('s.command-center.OnboardingSupervisorConnection.11')}</div>
      ) : <><div className="first-delivery-credential-grid">
        {openAICompatible ? (
          <label>
            <span>API FORMAT</span>
            <select className="form-control" onChange={event => state.selectApiProtocol(event.target.value)} value={state.form.api}>
              <option value="openai-responses">Responses API</option>
              <option value="openai-completions">Chat Completions</option>
            </select>
          </label>
        ) : null}
        <label>
          <span>BASE URL</span>
          <input className="form-control" onChange={event => state.updateField('baseUrl', event.target.value)} placeholder="https://api.example.com/v1" value={state.form.baseUrl} />
        </label>
        <label className="first-delivery-api-key">
          <span>API KEY · {configured ? tx('s.command-center.OnboardingSupervisorConnection.12') : tx('s.command-center.OnboardingSupervisorConnection.13')}</span>
          <div>
            <input
              autoComplete="new-password"
              className="form-control"
              onChange={event => state.updateField('apiKey', event.target.value)}
              placeholder={configured ? tx('s.command-center.OnboardingSupervisorConnection.14') : tx('s.command-center.OnboardingSupervisorConnection.15')}
              type={keyVisible ? 'text' : 'password'}
              value={state.form.apiKey}
            />
            <button onClick={() => setKeyVisible(current => !current)} type="button">{keyVisible ? tx('s.command-center.OnboardingSupervisorConnection.16') : tx('s.command-center.OnboardingSupervisorConnection.17')}</button>
          </div>
        </label>
      </div>
      <p className="first-delivery-flow-note">{tx('s.command-center.OnboardingSupervisorConnection.18')}</p></>}
    </section>
  );
}

function ConnectionResult({ result }) {
  return (
    <div className={`first-delivery-connection-result ${result.ok ? 'success' : 'error'}`} role="status">
      {result.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
      <span>{result.message || (result.ok ? tx('s.command-center.OnboardingSupervisorConnection.19') : tx('s.command-center.OnboardingSupervisorConnection.20'))}</span>
    </div>
  );
}
