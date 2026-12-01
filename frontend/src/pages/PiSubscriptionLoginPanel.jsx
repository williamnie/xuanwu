import { Copy, Download, ExternalLink, KeyRound, Loader2, LogOut, RefreshCw, Send } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../i18n/context.js';
import { CODEX_PROVIDER, subscriptionConfigured, subscriptionStatusLabel } from './piSubscriptionLogin.js';
import { tx } from '../i18n/tx.js';

/**
 * TD-8 L4：订阅账号登录。服务商列表来自 Pi SDK（支持 OAuth 的 provider），登录时按 SDK 的要求展示链接、设备码，
 * 或请用户输入授权码 / 选择登录方式。设置页与首次引导共用；所有按钮都是 secondary，页面主操作仍是"保存"。
 */
export function SubscriptionLoginPanel({ state, showLocalImport = true }) {
  const { t } = useI18n();
  const providerId = state.subscriptionProvider;
  const status = state.subscriptionStatus;
  const configured = subscriptionConfigured(providerId, state.oauthStatus, state.subscriptionStatuses);
  return (
    <div className="supervisor-oauth-panel subscription-login-panel">
      <div className="supervisor-oauth-heading">
        <div><strong>{t('credential.storedLogin')}</strong><p>{t('credential.storedHint')}</p></div>
      </div>
      <SubscriptionProviderPicker state={state} />
      <SubscriptionStatusLine configured={configured} status={status} />
      <LoginInteraction state={state} />
      <div className="supervisor-oauth-controls">
        <button className="btn btn-secondary" disabled={state.oauthBusy} onClick={state.startSubscriptionLogin} type="button">
          {state.oauthBusy ? <Loader2 size={14} className="spin-animation" /> : <KeyRound size={14} />} {configured ? tx('s.PiSubscriptionLoginPanel.1') : tx('s.PiSubscriptionLoginPanel.2')}
        </button>
        <button aria-label={tx('s.PiSubscriptionLoginPanel.3')} className="btn btn-secondary" disabled={state.oauthBusy} onClick={state.loadOAuthStatus} title={tx('s.PiSubscriptionLoginPanel.3')} type="button"><RefreshCw size={14} /></button>
        <button className="btn btn-secondary" disabled={state.oauthBusy || !configured} onClick={state.logoutSubscription} type="button"><LogOut size={14} /> {tx('s.PiSubscriptionLoginPanel.4')}</button>
      </div>
      {showLocalImport ? <LocalPiImport state={state} /> : null}
    </div>
  );
}

function SubscriptionProviderPicker({ state }) {
  const providers = state.oauthProviders.length > 0
    ? state.oauthProviders
    : [{ id: CODEX_PROVIDER, name: 'OpenAI (ChatGPT Plus/Pro)', configured: Boolean(state.oauthStatus?.pi_oauth?.configured) }];
  return (
    <label className="subscription-provider-field">
      <span className="ds-mono-label">PROVIDER</span>
      <select
        aria-label={tx('s.PiSubscriptionLoginPanel.5')}
        className="form-control"
        onChange={(event) => state.selectSubscriptionProvider(event.target.value)}
        value={state.subscriptionProvider}
      >
        {providers.map((provider) => (
          <option key={provider.id} value={provider.id}>{provider.oauth_name || provider.name}{provider.configured ? tx('s.PiSubscriptionLoginPanel.6') : ''}</option>
        ))}
      </select>
    </label>
  );
}

function SubscriptionStatusLine({ configured, status }) {
  const label = subscriptionStatusLabel(status, configured);
  return (
    <div className="supervisor-oauth-status" role="status">
      <span><i className={label.tone} />{tx('s.PiSubscriptionLoginPanel.7')}{label.text}</span>
      {status?.message ? <span className={label.tone === 'error' ? 'oauth-error' : ''}>{status.message}</span> : null}
    </div>
  );
}

function LoginInteraction({ state }) {
  const { authUrl, deviceCode, instructions, progress, prompt } = state.interaction;
  if (state.subscriptionStatus?.status !== 'pending') return null;
  return (
    <div className="subscription-login-steps">
      {authUrl ? (
        <div className="subscription-login-step">
          <span className="ds-mono-label">AUTH URL</span>
          <p>{instructions || tx('s.PiSubscriptionLoginPanel.8')}</p>
          <code>{authUrl}</code>
          <div className="supervisor-oauth-controls">
            <button className="btn btn-secondary" onClick={state.openSubscriptionUrl} type="button"><ExternalLink size={14} /> {tx('s.PiSubscriptionLoginPanel.9')}</button>
            <button className="btn btn-secondary" onClick={state.copySubscriptionUrl} type="button"><Copy size={14} /> {tx('s.PiSubscriptionLoginPanel.10')}</button>
          </div>
        </div>
      ) : null}
      {deviceCode ? (
        <div className="subscription-login-step">
          <span className="ds-mono-label">DEVICE CODE</span>
          <p>{tx('s.PiSubscriptionLoginPanel.11')}</p>
          <strong className="subscription-device-code">{deviceCode.userCode}</strong>
          <code>{deviceCode.verificationUri}</code>
          <div className="supervisor-oauth-controls">
            <button className="btn btn-secondary" onClick={state.openDeviceVerification} type="button"><ExternalLink size={14} /> {tx('s.PiSubscriptionLoginPanel.12')}</button>
            <button className="btn btn-secondary" onClick={state.copyDeviceCode} type="button"><Copy size={14} /> {tx('s.PiSubscriptionLoginPanel.13')}</button>
          </div>
        </div>
      ) : null}
      {prompt ? <LoginPrompt key={prompt.id} prompt={prompt} state={state} /> : null}
      {progress ? <p className="subscription-login-progress"><Loader2 size={13} className="spin-animation" /> {progress}</p> : null}
    </div>
  );
}

function LoginPrompt({ prompt, state }) {
  const [value, setValue] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submit = async (answer) => {
    setSubmitting(true);
    const ok = await state.respondSubscriptionPrompt(prompt.id, answer);
    setSubmitting(false);
    if (ok) setValue('');
  };
  if (prompt.type === 'select') {
    return (
      <div className="subscription-login-step">
        <span className="ds-mono-label">CHOOSE</span>
        <p>{prompt.message}</p>
        <div className="supervisor-oauth-controls">
          {prompt.options.map((option) => (
            <button className="btn btn-secondary" disabled={submitting} key={option.id} onClick={() => submit(option.id)} title={option.description || option.label} type="button">{option.label}</button>
          ))}
        </div>
      </div>
    );
  }
  return (
    <form className="subscription-login-step" onSubmit={(event) => { event.preventDefault(); if (value.trim()) void submit(value.trim()); }}>
      <span className="ds-mono-label">{prompt.type === 'manual_code' ? 'AUTH CODE' : 'INPUT'}</span>
      <p>{prompt.message}</p>
      <div className="subscription-login-input">
        <input
          aria-label={prompt.message}
          autoComplete="off"
          className="form-control"
          onChange={(event) => setValue(event.target.value)}
          placeholder={prompt.placeholder || (prompt.type === 'manual_code' ? tx('s.PiSubscriptionLoginPanel.14') : '')}
          type={prompt.type === 'secret' ? 'password' : 'text'}
          value={value}
        />
        <button className="btn btn-secondary" disabled={submitting || !value.trim()} type="submit">
          {submitting ? <Loader2 size={14} className="spin-animation" /> : <Send size={14} />} {tx('s.PiSubscriptionLoginPanel.15')}</button>
      </div>
    </form>
  );
}

function LocalPiImport({ state }) {
  return (
    <div className="subscription-local-import">
      <button className="btn btn-secondary" disabled={state.importingLocalPi} onClick={state.importLocalPi} type="button">
        {state.importingLocalPi ? <Loader2 size={14} className="spin-animation" /> : <Download size={14} />} {tx('s.PiSubscriptionLoginPanel.16')}</button>
      <span>{tx('s.PiSubscriptionLoginPanel.17')}</span>
    </div>
  );
}
