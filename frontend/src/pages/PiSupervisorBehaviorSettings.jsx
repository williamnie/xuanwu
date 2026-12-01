import { credentialReady } from './piCredentialSource.js';
import { isOAuthApi } from './piSubscriptionLogin.js';
import { Loader2, Save } from 'lucide-react';
import { connectionApiLabel } from './piProviderConnectionLabels.js';
import { Field } from './PiSettingsFields.jsx';
import { tx } from '../i18n/tx.js';

export function SupervisorBehaviorSettings({ state }) {
  return (
    <>
      <AppliedModelSummary state={state} />
      <details className="settings-more-disclosure supervisor-more-options">
        <summary><span><strong>{tx('s.PiSupervisorBehaviorSettings.1')}</strong><small>{tx('s.PiSupervisorBehaviorSettings.2')}</small></span></summary>
        <Field label={tx('s.PiSupervisorBehaviorSettings.2')}>
          <textarea className="form-control" rows={4} value={state.form.instructions} onChange={(event) => state.updateField('instructions', event.target.value)} />
        </Field>
      </details>
      <SupervisorEnableField form={state.form} updateField={state.updateField} />
      <SaveRow onSave={state.handleAgentSave} saving={state.saving} disabled={isOAuthApi(state.form.api) && !credentialReady(state.form, state.oauthStatus, state.subscriptionStatuses)} />
    </>
  );
}

function AppliedModelSummary({ state }) {
  return (
    <div className="supervisor-applied-model">
      <span><small>{tx('s.PiSupervisorBehaviorSettings.3')}</small><strong>{connectionApiLabel(state.form.api)} · {state.form.modelId}</strong></span>
      <em>{tx('s.PiSupervisorBehaviorSettings.4')}</em>
    </div>
  );
}

function SupervisorEnableField({ form, updateField }) {
  return <label className="supervisor-enable-field"><input type="checkbox" checked={form.enabled} onChange={(event) => updateField('enabled', event.target.checked)} /> {tx('s.PiSupervisorBehaviorSettings.5')}</label>;
}

function SaveRow({ onSave, saving, disabled }) {
  return (
    <div className="supervisor-save-row">
      <button className="btn btn-secondary" onClick={onSave} disabled={saving || disabled} type="button">{saving ? <Loader2 size={14} className="spin-animation" /> : <Save size={14} />} {tx('s.PiSupervisorBehaviorSettings.6')}</button>
      <span>{tx('s.PiSupervisorBehaviorSettings.7')}</span>
    </div>
  );
}
