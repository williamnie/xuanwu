import { codexLoginMessage, sourceForForm } from './piCredentialSource.js';
import { useState } from 'react';
import { useI18n } from '../i18n/context.js';
import { Field, TextField } from './PiSettingsFields.jsx';
import { CodexLoginReuse } from './PiCodexOAuthPanel.jsx';
import { SubscriptionLoginPanel } from './PiSubscriptionLoginPanel.jsx';
import { tx } from '../i18n/tx.js';

export function ConnectionModeTabs({ oauthMode, state }) {
  const { t } = useI18n();
  const reuse = oauthMode && sourceForForm(state.form) === 'codex_login';
  return (
    <fieldset className="settings-notification-modes provider-mode-tabs">
      <legend>{tx('s.PiProviderConnectionFlow.1')}</legend>
      <div className="settings-notification-mode">
        <label>
          <input checked={!oauthMode} name="assistant-connection-mode" onChange={state.selectApiMode} type="radio" />
          <span><strong>{tx('s.PiProviderConnectionFlow.2')}</strong><small>{tx('s.PiProviderConnectionFlow.3')}</small></span>
        </label>
      </div>
      <div className="settings-notification-mode">
        <label>
          <input checked={oauthMode && !reuse} name="assistant-connection-mode" onChange={state.selectOAuthMode} type="radio" />
          <span><strong>{t('credential.storedLogin')}</strong><small>{t('credential.storedHint')}</small></span>
        </label>
      </div>
      <div className="settings-notification-mode">
        <label>
          <input checked={reuse} disabled={!state.oauthStatus?.codex_login?.available && !reuse} name="assistant-connection-mode" onChange={state.selectCodexLogin} type="radio" />
          <span><strong>{t('credential.reuse')}</strong><small>{t('credential.reuseHint')}</small><small>{t(codexLoginMessage(state.oauthStatus?.codex_login))}</small></span>
        </label>
      </div>
    </fieldset>
  );
}

export function ApiConnectionFlow({ state }) {
  const configured = state.selectedProvider?.api_key_configured;
  return (
    <section className="provider-flow-section">
      <FlowHeading badge={tx('s.PiProviderConnectionFlow.4')} description={tx('s.PiProviderConnectionFlow.5')} title={tx('s.PiProviderConnectionFlow.6')} />
      <div className="provider-credential-grid">
        <ApiTypeField state={state} />
        <TextField form={state.form} hint="Base URL / API Path" label={tx('s.PiProviderConnectionFlow.7')} name="baseUrl" placeholder="https://api.openai.com/v1" updateField={state.updateField} />
        <ApiKeyField configured={configured} state={state} />
      </div>
    </section>
  );
}

function ApiKeyField({ configured, state }) {
  const [visible, setVisible] = useState(false);
  return (
    <Field className="provider-api-key-field" hint={tx('s.PiProviderConnectionFlow.8')} label={`API Key${configured ? tx('s.PiProviderConnectionFlow.9') : ''}`}>
      <div className="provider-key-control">
        <input
          autoComplete="new-password"
          className="form-control"
          onChange={(event) => state.updateField('apiKey', event.target.value)}
          placeholder={configured ? tx('s.PiProviderConnectionFlow.10') : tx('s.PiProviderConnectionFlow.11')}
          type={visible ? 'text' : 'password'}
          value={state.form.apiKey}
        />
        <button onClick={() => setVisible((current) => !current)} type="button">{visible ? tx('s.PiProviderConnectionFlow.12') : tx('s.PiProviderConnectionFlow.13')}</button>
      </div>
    </Field>
  );
}

export function OAuthConnectionFlow({ state }) {
  const { t } = useI18n();
  if (sourceForForm(state.form) === 'codex_login') return <CodexLoginReuse state={state} />;
  return (
    <section className="provider-flow-section">
      <FlowHeading badge={tx('s.PiProviderConnectionFlow.14')} description={t('credential.storedHint')} title={t('credential.storedLogin')} />
      <SubscriptionLoginPanel state={state} />
      <p className="supervisor-oauth-note">{tx('s.PiProviderConnectionFlow.15')}</p>
    </section>
  );
}

function FlowHeading({ badge, description, title }) {
  return (
    <div className="provider-flow-heading">
      <div><h4>{title}</h4><p>{description}</p></div>
      <span>{badge}</span>
    </div>
  );
}

function ApiTypeField({ state }) {
  return (
    <Field hint={tx('s.PiProviderConnectionFlow.16')} label={tx('s.PiProviderConnectionFlow.17')}>
      <select className="form-control" value={state.form.api} onChange={(event) => state.selectApiProtocol(event.target.value)}>
        <option value="openai-responses">OpenAI Responses</option>
        <option value="openai-completions">OpenAI Chat Completions</option>
        <option value="anthropic">Anthropic Messages</option>
        <option value="google">Google Gemini</option>
      </select>
    </Field>
  );
}
