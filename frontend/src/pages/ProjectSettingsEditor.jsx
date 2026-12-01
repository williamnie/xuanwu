import { agentProfileDisplayName } from '../utils/codeAgents.js';
import { projectNameFromPath } from './projects/projectSettingsForm.js';
import AgentProfileSelectOptions from '../components/AgentProfileSelectOptions.jsx';
import { nodeStatus } from './remoteNodesModel.js';
import useProjectSettingsEditor from './projects/useProjectSettingsEditor.js';
import ProjectRuntimeFields from './projects/ProjectRuntimeFields.jsx';
import './ProjectSettingsEditor.css';
import { tx } from '../i18n/tx.js';

export default function ProjectSettingsEditor({ layout = 'inline', mode = 'edit', onCancel, onSaved, project = null }) {
  const {
    ui, remote, selectedNode, presetCatalog,
    modelOptions, providerOptions, setFormField, setProjectNode, setProjectRuntimeField,
    handleSubmit, providerReady, historicalProviderPreserved,
  } = useProjectSettingsEditor({ mode, project, onSaved });
  const modal = layout === 'modal';
  return (
    <form className={modal ? 'project-config-modal-form' : 'project-settings-editor-form'} onSubmit={handleSubmit}>
      <div className={modal ? 'project-config-modal-body' : 'project-settings-editor-body'}>
        {ui.formError && <div className="project-settings-error" role="alert">{ui.formError}</div>}

        {ui.nodes.length > 0 || remote ? (
          <div className="form-group">
            <label><span className="ds-mono-label">{tx('s.ProjectSettingsEditor.1')}</span></label>
            <select
              aria-label={tx('s.ProjectSettingsEditor.1')}
              className="form-control"
              disabled={mode === 'edit'}
              onChange={event => setProjectNode(event.target.value)}
              value={ui.formNodeId}
            >
              <option value="">{tx('s.ProjectSettingsEditor.2')}</option>
              {ui.nodes.map(node => (
                <option key={node.id} value={node.id}>{node.name}{tx('s.ProjectSettingsEditor.3')}{nodeStatus(node).label}{tx('s.ProjectSettingsEditor.4')}</option>
              ))}
              {remote && !selectedNode ? <option value={ui.formNodeId}>{ui.formNodeId}{tx('s.ProjectSettingsEditor.5')}</option> : null}
            </select>
            <span className="project-settings-hint">
              {mode === 'edit'
                ? tx('s.ProjectSettingsEditor.6')
                : remote
                  ? tx('s.ProjectSettingsEditor.7')
                  : tx('s.ProjectSettingsEditor.8')}
            </span>
          </div>
        ) : null}

        <div className="form-group">
          <label><span className="ds-mono-label">{tx('s.ProjectSettingsEditor.9')}</span></label>
          <input
            autoFocus={mode === 'create'}
            className="form-control"
            onChange={event => setFormField('formCwd', event.target.value)}
            placeholder={remote ? tx('s.ProjectSettingsEditor.10') : '/Users/username/projects/project-name'}
            required
            type="text"
            value={ui.formCwd}
          />
          <span className="project-settings-hint">
            {remote ? tx('s.ProjectSettingsEditor.11') : tx('s.ProjectSettingsEditor.12')}{tx('s.ProjectSettingsEditor.13')}{ui.formCwd.trim() ? projectNameFromPath(ui.formCwd) : '—'}
          </span>
        </div>

        {mode === 'create' ? (
          <details className="project-settings-advanced">
            <summary>{tx('s.ProjectSettingsEditor.14')}</summary>
            <p>{tx('s.ProjectSettingsEditor.15')}</p>
            <ProjectRuntimeFields modelOptions={modelOptions} onFieldChange={setProjectRuntimeField} providerOptions={providerOptions} ui={ui} />
          </details>
        ) : (
          <>
            <ProjectRuntimeFields modelOptions={modelOptions} onFieldChange={setProjectRuntimeField} providerOptions={providerOptions} ui={ui} />
            <label className="form-group">
              <span className="ds-mono-label">{tx('s.ProjectSettingsEditor.16')}</span>
              <select className="form-control" value={ui.formAgentProfileId}
                disabled={ui.saving || ui.profilesLoading || presetCatalog.loading || Boolean(presetCatalog.error)}
                onChange={event => setFormField('formAgentProfileId', event.target.value)}>
                <option value="">{tx('s.ProjectSettingsEditor.17')}</option>
                <AgentProfileSelectOptions catalog={presetCatalog.catalog} profiles={ui.profiles} selectedProfileID={ui.formAgentProfileId} />
              </select>
            </label>
            {presetCatalog.error ? <p className="project-settings-error" role="alert">{presetCatalog.error}</p> : null}
            <p className="project-settings-hint">
              {tx('s.ProjectSettingsEditor.16')}{tx('s.ProjectSettingsEditor.18')}{agentProfileDisplayName(ui.profiles.find(profile => profile.id === ui.formAgentProfileId)?.name || (ui.formAgentProfileId === project?.default_agent_profile_id ? project?.default_agent_profile?.name : '')) || ui.formAgentProfileId || (tx('s.ProjectSettingsEditor.17'))} · {' '}
              <a href="#/settings?section=advanced:presets" onClick={onCancel}>{tx('s.ProjectSettingsEditor.19')}</a>
              {ui.profileError ? <span role="alert">{ui.profileError}</span> : null}
            </p>
          </>
        )}
      </div>

      <div className={modal ? 'project-config-modal-footer' : 'project-settings-editor-footer'}>
        {onCancel && <button className="btn btn-secondary" disabled={ui.saving} onClick={onCancel} type="button">{tx('s.ProjectSettingsEditor.20')}</button>}
        <button className="btn btn-primary" disabled={ui.saving || ui.providerCatalogLoading || presetCatalog.loading || Boolean(presetCatalog.error) || (!providerReady && !historicalProviderPreserved)} type="submit">
          {ui.saving ? tx('s.ProjectSettingsEditor.21') : mode === 'create' ? tx('s.ProjectSettingsEditor.22') : tx('s.ProjectSettingsEditor.23')}
        </button>
      </div>
    </form>
  );
}
