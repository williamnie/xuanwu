import { useI18n } from '../../i18n/context.js';
import { serviceTierOptions } from '../../utils/serviceTier.js';
import { codeAgentLabel, providerSupportsServiceTier } from '../../utils/codeAgents.js';
import { executionPolicyPresets, executionPolicyValue, isolationLabel, policyFromValue } from '../../utils/executionPolicy.js';
import { tx } from '../../i18n/tx.js';

export default function ProjectRuntimeFields({ modelOptions, onFieldChange, providerOptions, ui }) {
  const { language } = useI18n();
  const english = language === 'en-US';
  const providerReady = providerOptions.some(option => option.value === ui.formProvider);
  const providerSelectDisabled = ui.providerCatalogLoading || Boolean(ui.providerCatalogError) || providerOptions.length === 0;
  const policyOptions = executionPolicyPresets(ui.providerCatalog, ui.formProvider, ui.formExecutionPolicy);
  const policyValue = executionPolicyValue(ui.formExecutionPolicy);

  return (
    <div className="project-runtime-fields">
      <div className="form-group">
        <label><span className="ds-mono-label">{tx('s.projects.ProjectRuntimeFields.1')}</span></label>
        <select
          aria-busy={ui.providerCatalogLoading}
          className={`form-control${ui.providerCatalogLoading ? ' project-settings-control-loading' : ''}`}
          disabled={providerSelectDisabled}
          onChange={event => onFieldChange('formProvider', event.target.value)}
          value={ui.formProvider}
        >
          {ui.providerCatalogLoading && <option value="">{tx('s.projects.ProjectRuntimeFields.2')}</option>}
          {!ui.providerCatalogLoading && ui.providerCatalogError && <option value="">{tx('s.projects.ProjectRuntimeFields.3')}</option>}
          {!ui.providerCatalogLoading && !ui.providerCatalogError && providerOptions.length === 0 && <option value="">{tx('s.projects.ProjectRuntimeFields.4')}</option>}
          {!ui.providerCatalogLoading && !ui.providerCatalogError && ui.formProvider && !providerReady && (
            <option disabled value={ui.formProvider}>{codeAgentLabel(ui.formProvider, ui.providerCatalog)}{tx('s.projects.ProjectRuntimeFields.5')}</option>
          )}
          {providerOptions.map(option => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
        <span
          aria-live="polite"
          className={`project-settings-hint${ui.providerCatalogLoading ? ' project-settings-loading-hint' : ''}${ui.providerCatalogError || (!ui.providerCatalogLoading && !providerReady) ? ' project-settings-hint-error' : ''}`}
          role="status"
        >
          {ui.providerCatalogLoading
            ? tx('s.projects.ProjectRuntimeFields.6')
            : ui.providerCatalogError
              ? tx('s.projects.ProjectRuntimeFields.7', { providerCatalogError: ui.providerCatalogError })
              : !providerReady
                ? tx('s.projects.ProjectRuntimeFields.8')
                : tx('s.projects.ProjectRuntimeFields.9')}
        </span>
      </div>

      <div className="form-group">
        <label><span className="ds-mono-label">{tx('s.projects.ProjectRuntimeFields.10')}</span></label>
        <select aria-label={tx('s.projects.ProjectRuntimeFields.10')} className="form-control" disabled={ui.codexModelsLoading} onChange={event => onFieldChange('formModel', event.target.value)} value={ui.formModel}>
          {modelOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
        <span className="project-settings-hint">
          {ui.codexModelsLoading
            ? (tx('s.projects.ProjectRuntimeFields.11'))
            : ui.codexModelsError
              ? (english ? `Model list unavailable; current value preserved: ${ui.codexModelsError}` : tx('s.projects.ProjectRuntimeFields.12', { codexModelsError: ui.codexModelsError }))
              : ui.formProvider === 'qoder' && ui.codexModels.some(model => model?.verified === false)
                ? (tx('s.projects.ProjectRuntimeFields.13'))
                : (tx('s.projects.ProjectRuntimeFields.14'))}
        </span>
      </div>
      {providerSupportsServiceTier(ui.formProvider) ? (
        <details className="project-settings-advanced">
          <summary>{tx('s.projects.ProjectRuntimeFields.15')}</summary>
          <div className="project-runtime-fields">
            <div className="form-group">
              <label><span className="ds-mono-label">{tx('s.projects.ProjectRuntimeFields.16')}</span></label>
              <select className="form-control" onChange={event => onFieldChange('formServiceTier', event.target.value)} value={ui.formServiceTier}>
                {serviceTierOptions(ui.formServiceTier).map(option => <option key={option.value || 'standard'} value={option.value}>{english ? ({ '': 'Standard', priority: 'Fast' }[option.value] || option.label) : option.label}</option>)}
              </select>
              <span className="project-settings-hint">{tx('s.projects.ProjectRuntimeFields.17')}</span>
            </div>
          </div>
        </details>
      ) : null}

      <div className="form-group">
        <label><span className="ds-mono-label">{tx('s.projects.ProjectRuntimeFields.18')}</span></label>
        <select className="form-control" onChange={event => onFieldChange('formExecutionPolicy', policyFromValue(event.target.value))} value={policyValue}>
          {policyOptions.map(option => (
            <option disabled={option.disabled} key={option.id} value={option.value} title={option.reason}>{option.label}{option.disabled ? tx('s.projects.ProjectRuntimeFields.19') : ''}</option>
          ))}
        </select>
        <span className="project-settings-hint">{tx('s.projects.ProjectRuntimeFields.20')}{isolationLabel(ui.providerCatalog, ui.formProvider)}{tx('s.projects.ProjectRuntimeFields.21')}</span>
        {ui.formExecutionPolicy.access !== 'unrestricted-host' || ui.formExecutionPolicy.approval !== 'unattended' ? (
          <div className="project-settings-permission-notice" role="status">{tx('s.projects.ProjectRuntimeFields.22')}</div>
        ) : null}
      </div>
    </div>
  );
}
