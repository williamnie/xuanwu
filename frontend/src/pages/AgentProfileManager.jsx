import { useI18n } from '../i18n/context.js';
import { serviceTierOptions } from '../utils/serviceTier.js';
import { agentProfileDisplayName, codeAgentLabel, providerReportsModelEfforts, providerSupportsServiceTier } from '../utils/codeAgents.js';
import { executionPolicyPresets, executionPolicyValue, policyFromValue } from '../utils/executionPolicy.js';
import './ProjectSettingsEditor.css';
import { tx } from '../i18n/tx.js';

export default function AgentProfileManager({ profiles, loading, form, error, modelOptions, models, modelsError, modelsLoading, onFieldChange, onSubmit, onEdit, onReset, providerCatalog, providerOptions, saving }) {
  const { language } = useI18n();
  const copy = (zh, en) => language === 'en-US' ? en : zh;
  const providerReady = providerOptions.some(option => option.value === form.provider);
  const profilePolicyOptions = executionPolicyPresets(providerCatalog, form.provider, form.execution_policy, true);
  const profilePolicyValue = form.execution_policy ? executionPolicyValue(form.execution_policy) : '';
  return (
    <div className="project-profile-manager">
      <div>
        <div className="project-profile-title">{copy(tx('s.AgentProfileManager.1'), 'Execution presets')}</div>
        <p className="project-profile-copy">{copy(tx('s.AgentProfileManager.2'), 'Name a reusable execution setup. Presets do not install plugins or expand project permissions.')}</p>
      </div>
      {error && <div className="project-profile-error">{error}</div>}
      <div className="project-profile-fields">
        <div className="form-group">
          <label><span className="ds-mono-label">{copy(tx('s.AgentProfileManager.3'), 'Preset name')}</span></label>
          <input className="form-control" placeholder={copy(tx('s.AgentProfileManager.4'), 'For example: frontend development')} value={form.name} onChange={event => onFieldChange('name', event.target.value)} />
        </div>
        <div className="form-group">
          <label><span className="ds-mono-label">{copy(tx('s.AgentProfileManager.5'), 'Default instructions (optional)')}</span></label>
          <textarea className="form-control" rows={3} placeholder={copy(tx('s.AgentProfileManager.6'), 'For example: run frontend tests and keep changes focused')} value={form.default_instructions} onChange={event => onFieldChange('default_instructions', event.target.value)} />
        </div>
        <details className="project-profile-overrides">
          <summary>{copy(tx('s.AgentProfileManager.7'), 'More options')}</summary>
          <p>{copy(tx('s.AgentProfileManager.8'), 'Only set values that should override project defaults.')}</p>
          <div className="form-group">
            <label><span className="ds-mono-label">{copy(tx('s.AgentProfileManager.9'), 'Preset ID')}</span></label>
            <input className="form-control" placeholder={copy(tx('s.AgentProfileManager.10'), 'Leave blank to generate from the name')} value={form.id} onChange={event => onFieldChange('id', event.target.value)} />
          </div>
          <div className="project-settings-grid project-profile-grid">
            <label className="form-group"><span className="ds-mono-label">{copy(tx('s.AgentProfileManager.11'), 'Coding tool')}</span>
              <select className="form-control" value={form.provider} onChange={event => onFieldChange('provider', event.target.value)}>
                {!providerReady && form.provider ? <option disabled value={form.provider}>{codeAgentLabel(form.provider, providerCatalog)}{tx('s.AgentProfileManager.12')}</option> : null}
                {providerOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>
            <label className="form-group"><span className="ds-mono-label">{copy(tx('s.AgentProfileManager.13'), 'Default model')}</span>
              {form.provider === 'qoder' || modelsError ? (
                <input className="form-control" list="profile-provider-model-suggestions" placeholder={copy(tx('s.AgentProfileManager.14'), 'Default or custom model ID')} value={form.model} onChange={event => onFieldChange('model', event.target.value)} />
              ) : (
                <select className="form-control" disabled={modelsLoading} value={form.model} onChange={event => onFieldChange('model', event.target.value)}>
                  {modelOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              )}
              <datalist id="profile-provider-model-suggestions">
                {modelOptions.filter(option => option.value).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </datalist>
            </label>
            <label className="form-group"><span className="ds-mono-label">{copy(tx('s.AgentProfileManager.15'), 'Reasoning depth')}</span>
              <select className="form-control" value={form.reasoning_effort} onChange={event => onFieldChange('reasoning_effort', event.target.value)}>
                {profileEffortOptions(form, models, language).map(option => <option key={option.value || 'default'} value={option.value}>{option.label}</option>)}
              </select>
            </label>
            {providerSupportsServiceTier(form.provider) ? <label className="form-group"><span className="ds-mono-label">{copy(tx('s.AgentProfileManager.16'), 'Execution speed')}</span>
              <select className="form-control" value={form.service_tier} onChange={event => onFieldChange('service_tier', event.target.value)}>
                {serviceTierOptions(form.service_tier).map(option => <option key={option.value || 'standard'} value={option.value}>{option.label}</option>)}
              </select>
            </label> : null}
            <label className="form-group"><span className="ds-mono-label">{copy(tx('s.AgentProfileManager.17'), 'Permissions and confirmation')}</span>
              <select className="form-control" value={profilePolicyValue} onChange={event => onFieldChange('execution_policy', event.target.value ? policyFromValue(event.target.value) : null)}>
                {profilePolicyOptions.map(option => <option disabled={option.disabled} key={option.id} value={option.value}>{option.label}{option.disabled ? tx('s.AgentProfileManager.18') : ''}</option>)}
              </select>
            </label>
          </div>
          <div className="project-settings-grid project-profile-grid">
            <label className="form-group"><span className="ds-mono-label">{copy(tx('s.AgentProfileManager.19'), 'Skill intents (optional)')}</span>
              <input className="form-control" placeholder={copy(tx('s.AgentProfileManager.20'), 'Comma-separated values')} value={form.skill_intents} onChange={event => onFieldChange('skill_intents', event.target.value)} />
            </label>
          </div>
        </details>
        <div className="project-profile-actions">
          <span>{loading ? copy(tx('s.AgentProfileManager.21'), 'Loading presets…') : copy(tx('s.AgentProfileManager.22', { profilesLength: profiles.length }), `${profiles.length} presets`)}</span>
          <div><button type="button" className="btn btn-secondary" disabled={saving} onClick={onReset}>{copy(tx('s.AgentProfileManager.23'), 'New preset')}</button><button type="button" className="btn btn-secondary" disabled={saving || loading} onClick={onSubmit}>{copy(tx('s.AgentProfileManager.24'), 'Save preset')}</button></div>
        </div>
      </div>
      {profiles.length > 0 && <div className="project-profile-list">{profiles.map(profile => <button key={profile.id} type="button" className="kanban-card-action-btn" onClick={() => onEdit(profile)}>{agentProfileDisplayName(profile.name)} · {profile.id}</button>)}</div>}
    </div>
  );
}

function profileEffortOptions(form, models = []) {
  const inherited = { value: '', label: tx('s.AgentProfileManager.25') };
  if (!providerReportsModelEfforts(form.provider)) return [
    inherited,
    { value: 'low', label: tx('s.AgentProfileManager.26') },
    { value: 'medium', label: tx('s.AgentProfileManager.27') },
    { value: 'high', label: tx('s.AgentProfileManager.28') },
    { value: 'xhigh', label: tx('s.AgentProfileManager.29') },
  ];
  const selected = models.find(model => (model?.id || model?.model) === form.model);
  const efforts = Array.isArray(selected?.supportedReasoningEfforts)
    ? selected.supportedReasoningEfforts.map(item => item?.reasoningEffort).filter(Boolean)
    : [];
  if (!selected?.verified || !efforts.length) {
    return form.reasoning_effort ? [inherited, { value: form.reasoning_effort, label: `${form.reasoning_effort} (${tx('s.AgentProfileManager.30')})` }] : [inherited];
  }
  return [inherited, ...efforts.map(value => ({ value, label: value }))];
}
