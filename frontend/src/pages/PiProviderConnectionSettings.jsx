import { credentialReady, sourceMatches } from './piCredentialSource.js';
import { CheckCircle2, KeyRound, Loader2, PlugZap, RefreshCw, Save, Trash2, XCircle } from 'lucide-react';
import { useState } from 'react';
import { ConnectionModeTabs, ApiConnectionFlow, OAuthConnectionFlow } from './PiProviderConnectionFlow.jsx';
import { ConnectionProgress } from './PiProviderConnectionProgress.jsx';
import { connectionDisplayName } from './piProviderConnectionLabels.js';
import { isOAuthApi } from './piSubscriptionLogin.js';

import { Field } from './PiSettingsFields.jsx';
import { tx } from '../i18n/tx.js';

export function ProviderConnectionSettings({ state }) {
  const oauthMode = isOAuthApi(state.form.api);
  return (
    <div className="provider-console">
      <div className="provider-console-main">
        <SavedConnectionPicker key={state.selectedProvider?.id || 'new-connection'} state={state} />
        <ConnectionModeTabs oauthMode={oauthMode} state={state} />
        {oauthMode ? <OAuthConnectionFlow state={state} /> : <ApiConnectionFlow state={state} />}
        <ModelSelection state={state} />
        <ConnectionResult state={state} />
        <ConnectionActions state={state} />
        <ProviderSummary providers={state.providers} />
      </div>
      <ConnectionProgress oauthMode={oauthMode} state={state} />
    </div>
  );
}

function SavedConnectionPicker({ state }) {
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const provider = state.selectedProvider;
  const deleting = state.deletingProviderId === provider?.id;
  return (
    <div className="provider-connection-picker-block">
      <div className="provider-connection-toolbar">
        <span className="provider-console-label">CONNECTION</span>
        <div className="provider-connection-picker">
          <label>
            <span>{tx('s.PiProviderConnectionSettings.1')}</span>
            <select
              aria-label={tx('s.PiProviderConnectionSettings.1')}
              className="form-control"
              onChange={(event) => event.target.value ? state.selectModelProvider(event.target.value) : state.startNewApiConnection()}
              value={provider?.id || ''}
            >
              <option value="">{tx('s.PiProviderConnectionSettings.2')}</option>
              {state.providers.map((item) => <option key={item.id} value={item.id}>{connectionDisplayName(item)}</option>)}
            </select>
          </label>
          {provider ? (
            <button
              className="btn btn-secondary provider-delete-trigger"
              disabled={provider.in_use || deleting}
              onClick={() => setConfirmingDelete(true)}
              title={provider.in_use ? tx('s.PiProviderConnectionSettings.3') : tx('s.PiProviderConnectionSettings.4')}
              type="button"
            >
              <Trash2 size={13} /> {provider.in_use ? tx('s.PiProviderConnectionSettings.5') : tx('s.PiProviderConnectionSettings.6')}
            </button>
          ) : null}
        </div>
      </div>
      {confirmingDelete && provider ? (
        <div aria-labelledby="provider-delete-confirm-title" className="provider-delete-confirm" role="alertdialog">
          <div>
            <strong id="provider-delete-confirm-title">{tx('s.PiProviderConnectionSettings.7')} {connectionDisplayName(provider)}{tx('s.PiProviderConnectionSettings.8')}</strong>
            <span>{provider.id === 'openai-codex' ? tx('s.PiProviderConnectionSettings.9') : tx('s.PiProviderConnectionSettings.10')}</span>
          </div>
          <div>
            <button className="btn btn-secondary" disabled={deleting} onClick={() => setConfirmingDelete(false)} type="button">{tx('s.PiProviderConnectionSettings.11')}</button>
            <button
              className="btn provider-delete-confirm-button"
              disabled={deleting}
              onClick={async () => {
                if (await state.deleteProviderConnection(provider.id)) setConfirmingDelete(false);
              }}
              type="button"
            >
              <Trash2 size={13} /> {deleting ? tx('s.PiProviderConnectionSettings.12') : tx('s.PiProviderConnectionSettings.13')}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ModelSelection({ state }) {
  const discovery = state.modelDiscovery.providerId === state.form.modelProvider ? state.modelDiscovery : null;
  return (
    <section className="provider-model-section">
      <div className="provider-model-heading">
        <div><strong>{tx('s.PiProviderConnectionSettings.14')}</strong><span>{modelDiscoveryHelp(discovery)}</span></div>
        <button className="btn btn-secondary" disabled={discovery?.busy} onClick={state.discoverModels} type="button">
          {discovery?.busy ? <Loader2 size={14} className="spin-animation" /> : <RefreshCw size={14} />} {tx('s.PiProviderConnectionSettings.15')}</button>
      </div>
      <RemoteModelField key={state.form.modelProvider} state={state} />
      <ThinkingField form={state.form} updateField={state.updateField} />
    </section>
  );
}

function ThinkingField({ form, updateField }) {
  return (
    <Field label={tx('s.PiProviderConnectionSettings.16')}>
      <select className="form-control" value={form.thinkingLevel} onChange={(event) => updateField('thinkingLevel', event.target.value)}>
        {['off', 'minimal', 'low', 'medium', 'high', 'xhigh'].map((level) => <option key={level} value={level}>{level}</option>)}
      </select>
    </Field>
  );
}

function modelDiscoveryHelp(discovery) {
  if (discovery?.busy) return tx('s.PiProviderConnectionSettings.17');
  if (discovery?.result?.ok) return tx('s.PiProviderConnectionSettings.18', { value: discovery.result.models?.length || 0 });
  if (discovery?.result && !discovery.result.ok) return discovery.result.message || tx('s.PiProviderConnectionSettings.19');
  return tx('s.PiProviderConnectionSettings.20');
}

function RemoteModelField({ state }) {
  const [manual, setManual] = useState(false);
  const discovery = state.modelDiscovery.providerId === state.form.modelProvider ? state.modelDiscovery : null;
  const failed = Boolean(discovery?.result && !discovery.result.ok);
  const manualMode = manual || failed;

  return (
    <div className="provider-model-row">
      {manualMode ? (
        <input aria-label={tx('s.PiProviderConnectionSettings.21')} className="form-control" onChange={(event) => state.updateField('modelId', event.target.value)} placeholder={tx('s.PiProviderConnectionSettings.22')} value={state.form.modelId} />
      ) : (
        <select aria-label={tx('s.PiProviderConnectionSettings.23')} className="form-control" disabled={!state.modelSelectAvailable || discovery?.busy} onChange={(event) => state.updateField('modelId', event.target.value)} value={state.form.modelId}>
          {state.modelOptions.map((model) => <option key={model} value={model}>{model}</option>)}
        </select>
      )}
      <button className="btn btn-secondary" disabled={manualMode && failed} onClick={() => setManual((current) => !current)} type="button">
        {manualMode ? tx('s.PiProviderConnectionSettings.24') : tx('s.PiProviderConnectionSettings.25')}
      </button>
    </div>
  );
}

function ConnectionActions({ state }) {
  const busy = state.connectionTest.busy && state.connectionTest.providerId === state.form.modelProvider;
  return (
    <footer className="provider-connection-actions">
      <p>{tx('s.PiProviderConnectionSettings.26')}</p>
      <div>
        <button className="btn btn-secondary" disabled={busy} onClick={state.testConnection} type="button">
          {busy ? <Loader2 size={14} className="spin-animation" /> : <PlugZap size={14} />} {tx('s.PiProviderConnectionSettings.27')}</button>
        <button className="btn btn-primary" disabled={state.saving || (isOAuthApi(state.form.api) && !credentialReady(state.form, state.oauthStatus, state.subscriptionStatuses))} onClick={state.handleConnectionApply} type="button">
          {state.saving ? <Loader2 size={14} className="spin-animation" /> : <Save size={14} />} {tx('s.PiProviderConnectionSettings.28')}</button>
      </div>
    </footer>
  );
}

function ConnectionResult({ state }) {
  const test = state.connectionTest;
  if (test.providerId !== state.form.modelProvider || !sourceMatches(state.form, test) || !test.result) return null;
  return (
    <div className={`provider-test-result ${test.result.ok ? 'success' : 'error'}`} role="status">
      {test.result.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
      <span>{test.result.message || (test.result.ok ? tx('s.PiProviderConnectionSettings.29') : tx('s.PiProviderConnectionSettings.30'))}</span>
    </div>
  );
}

function ProviderSummary({ providers }) {
  if (providers.length === 0) return null;
  return (
    <details className="provider-saved-connections">
      <summary>{tx('s.PiProviderConnectionSettings.31')} <span>{providers.length}</span></summary>
      <div>
        {providers.map((provider) => (
          <span key={provider.id}><KeyRound size={13} color={provider.api_key_configured ? 'var(--success)' : 'var(--text-muted)'} />{connectionDisplayName(provider)}</span>
        ))}
      </div>
    </details>
  );
}
