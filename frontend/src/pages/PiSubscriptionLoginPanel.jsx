import { Copy, Download, ExternalLink, KeyRound, Loader2, LogOut, RefreshCw, Send } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../i18n/context.js';
import { CODEX_PROVIDER, subscriptionConfigured, subscriptionStatusLabel } from './piSubscriptionLogin.js';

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
          {state.oauthBusy ? <Loader2 size={14} className="spin-animation" /> : <KeyRound size={14} />} {configured ? '重新登录' : '登录'}
        </button>
        <button aria-label="刷新登录状态" className="btn btn-secondary" disabled={state.oauthBusy} onClick={state.loadOAuthStatus} title="刷新登录状态" type="button"><RefreshCw size={14} /></button>
        <button className="btn btn-secondary" disabled={state.oauthBusy || !configured} onClick={state.logoutSubscription} type="button"><LogOut size={14} /> 退出登录</button>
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
        aria-label="订阅服务商"
        className="form-control"
        onChange={(event) => state.selectSubscriptionProvider(event.target.value)}
        value={state.subscriptionProvider}
      >
        {providers.map((provider) => (
          <option key={provider.id} value={provider.id}>{provider.oauth_name || provider.name}{provider.configured ? ' · 已登录' : ''}</option>
        ))}
      </select>
    </label>
  );
}

function SubscriptionStatusLine({ configured, status }) {
  const label = subscriptionStatusLabel(status, configured);
  return (
    <div className="supervisor-oauth-status" role="status">
      <span><i className={label.tone} />授权：{label.text}</span>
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
          <p>{instructions || '在已登录该服务商账号的浏览器里打开授权页，完成后回到这里。'}</p>
          <code>{authUrl}</code>
          <div className="supervisor-oauth-controls">
            <button className="btn btn-secondary" onClick={state.openSubscriptionUrl} type="button"><ExternalLink size={14} /> 打开授权页</button>
            <button className="btn btn-secondary" onClick={state.copySubscriptionUrl} type="button"><Copy size={14} /> 复制登录地址</button>
          </div>
        </div>
      ) : null}
      {deviceCode ? (
        <div className="subscription-login-step">
          <span className="ds-mono-label">DEVICE CODE</span>
          <p>打开验证页并输入下面的设备码：</p>
          <strong className="subscription-device-code">{deviceCode.userCode}</strong>
          <code>{deviceCode.verificationUri}</code>
          <div className="supervisor-oauth-controls">
            <button className="btn btn-secondary" onClick={state.openDeviceVerification} type="button"><ExternalLink size={14} /> 打开验证页</button>
            <button className="btn btn-secondary" onClick={state.copyDeviceCode} type="button"><Copy size={14} /> 复制设备码</button>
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
          placeholder={prompt.placeholder || (prompt.type === 'manual_code' ? '粘贴授权码或浏览器地址栏里的回调 URL' : '')}
          type={prompt.type === 'secret' ? 'password' : 'text'}
          value={value}
        />
        <button className="btn btn-secondary" disabled={submitting || !value.trim()} type="submit">
          {submitting ? <Loader2 size={14} className="spin-animation" /> : <Send size={14} />} 提交
        </button>
      </div>
    </form>
  );
}

function LocalPiImport({ state }) {
  return (
    <div className="subscription-local-import">
      <button className="btn btn-secondary" disabled={state.importingLocalPi} onClick={state.importLocalPi} type="button">
        {state.importingLocalPi ? <Loader2 size={14} className="spin-animation" /> : <Download size={14} />} 从本机 Pi 导入
      </button>
      <span>一次性复制本机 ~/.pi/agent 里已登录的凭据，玄武已有的不覆盖；只能在玄武所在的机器上本机打开设置页时使用。</span>
    </div>
  );
}
