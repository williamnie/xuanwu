import { providerSupportsServiceTier } from '../../utils/codeAgents.js';
import { projectOptionLabel } from '../../utils/projectOptionLabel.js';
import { useProjectNodes } from '../../store/useProjectNodes.js';
import { ArrowUp, Brain, Folder, Gauge, Loader2, ShieldAlert, SlidersHorizontal } from 'lucide-react';
import PromptEditor from '../../components/editor/PromptEditor';
import SessionCommandPanel from './SessionCommandPanel';
import { clearSessionCommandState, createSessionCommandState } from './sessionCommands';
import {
  availableProviderModels,
  availableProviderModelValue,
  modelLabel,
  providerLabel as projectProviderLabel,
  serviceTierOptions,
} from './sessionOptions';
import { addSessionReference, hasComposerContent, removeSessionReference } from './sessionReferences';
import { applyExecutionPolicy, executionPolicyPresets, executionPolicyValue, isolationLabel, policyFromValue, settingsExecutionPolicy } from '../../utils/executionPolicy';
import { tx } from '../../i18n/tx.js';

export default function NewSessionWorkspace({
  selectedProject,
  prompt,
  setPrompt,
  promptCommand,
  newCommandContext,
  commandExecuting,
  promptCommandResult,
  promptCommandError,
  executeNewSessionCommand,
  setPromptCommand,
  setPromptCommandError,
  setPromptCommandResult,
  sessionComposerSuggestions,
  onSuggestionContextChange,
  newSessionReferenceDetails,
  promptReferences,
  setPromptReferences,
  sending,
  newSessionReferenceValidation,
  handleCreateNewSession,
  sessionSettings,
  handleSettingChange,
  models,
  modelsError,
  modelsLoading,
  projectId,
  handleProjectChange,
  sessionProjects,
  providerOptions = [],
  providerCatalog = [],
  blockedReason = '',
}) {
  const nodesById = useProjectNodes();
  const selectedProviderAvailable = providerOptions.some(option => option.id === sessionSettings.provider);
  return (
    <div className="new-session-container animate-fade-in">
      <div className="new-session-center-card">
        <header className="new-session-head">
          <h1 className="new-session-title">{tx('s.sessions.NewSessionWorkspace.1')} <em>{selectedProject?.name || tx('s.sessions.NewSessionWorkspace.2')}</em> {tx('s.sessions.NewSessionWorkspace.3')}</h1>
          <p className="new-session-subtitle">{tx('s.sessions.NewSessionWorkspace.4')}</p>
        </header>

        <div className="new-session-composer-wrapper">
          <SessionCommandPanel
            commandState={promptCommand}
            context={newCommandContext}
            executing={commandExecuting}
            result={promptCommandResult}
            error={promptCommandError}
            onExecute={executeNewSessionCommand}
            onCancel={() => {
              setPromptCommand(clearSessionCommandState());
              setPromptCommandError('');
            }}
          />
          <PromptEditor
            value={prompt}
            onChange={setPrompt}
            placeholder={tx('s.sessions.NewSessionWorkspace.5')}
            minHeight={80}
            variant="composer"
            suggestions={sessionComposerSuggestions}
            onSuggestionContextChange={onSuggestionContextChange}
            referenceDetails={newSessionReferenceDetails}
            onAttachReference={(reference) => setPromptReferences((current) => addSessionReference(current, reference))}
            onRemoveReference={(key) => setPromptReferences((current) => removeSessionReference(current, key))}
            onSelectCommand={(command) => {
              setPromptCommand(createSessionCommandState(command));
              setPromptCommandResult(null);
              setPromptCommandError('');
            }}
            onSubmitKey={!blockedReason && selectedProviderAvailable && !promptCommand && !sending && hasComposerContent(prompt, promptReferences) && !newSessionReferenceValidation.hasErrors ? handleCreateNewSession : null}
            footerControls={(
              <NewSessionPermissionControl
                settings={sessionSettings}
                onSettingChange={handleSettingChange}
                providerCatalog={providerCatalog}
              />
            )}
            actions={(
              <NewSessionComposerActions
                settings={sessionSettings}
                models={models}
                modelsError={modelsError}
                modelsLoading={modelsLoading}
                sending={sending}
                canSubmit={!blockedReason && selectedProviderAvailable && !promptCommand && hasComposerContent(prompt, promptReferences) && !newSessionReferenceValidation.hasErrors}
                onModelChange={(value) => handleSettingChange('model', value)}
                onServiceTierChange={(value) => handleSettingChange('serviceTier', value)}
                onSubmit={handleCreateNewSession}
              />
            )}
          />
        </div>

        {blockedReason ? <p className="new-session-subtitle" role="status">{blockedReason}</p> : null}

        <div className="new-session-bottom-tags">
          <div className="bottom-tag-select">
            <Folder size={13} />
            <span>{tx('s.sessions.NewSessionWorkspace.6')} {selectedProject ? projectOptionLabel(selectedProject, nodesById, selectedProject.name || tx('s.sessions.NewSessionWorkspace.7')) : tx('s.sessions.NewSessionWorkspace.7')}</span>
            <select value={projectId} onChange={(event) => handleProjectChange(event.target.value)}>
              <option value="">{tx('s.sessions.NewSessionWorkspace.8')}</option>
              {sessionProjects.map((project) => (
                <option key={project.id} value={project.id}>{projectOptionLabel(project, nodesById, project.name)}</option>
              ))}
            </select>
          </div>

          <div className="bottom-tag-select">
            <SlidersHorizontal size={13} />
            <span>Coding tool: {selectedProviderAvailable ? providerOptions.find(option => option.id === sessionSettings.provider)?.label : tx('s.sessions.NewSessionWorkspace.7')}</span>
            <select value={selectedProviderAvailable ? sessionSettings.provider : ''} onChange={(event) => handleSettingChange('provider', event.target.value)}>
              {!selectedProviderAvailable ? <option disabled value="">{tx('s.sessions.NewSessionWorkspace.9')}</option> : null}
              {providerOptions.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
            </select>
          </div>

          <div className="bottom-tag-select" title={tx('s.sessions.NewSessionWorkspace.10')}>
            <SlidersHorizontal size={13} />
            <span>{isolationLabel(providerCatalog, sessionSettings.provider)}</span>
          </div>
        </div>

        <p className="new-session-starters-label">{tx('s.sessions.NewSessionWorkspace.11')}</p>
        <div className="new-session-starters">
          {NEW_SESSION_STARTERS.map((starter) => (
            <button key={starter.title} onClick={() => setPrompt(starter.prompt)} type="button">
              <span>{starter.title}</span>
              <small>{starter.detail}</small>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

const NEW_SESSION_STARTERS = [
  { title: tx('s.sessions.NewSessionWorkspace.12'), detail: tx('s.sessions.NewSessionWorkspace.13'), prompt: tx('s.sessions.NewSessionWorkspace.14') },
  { title: tx('s.sessions.NewSessionWorkspace.15'), detail: tx('s.sessions.NewSessionWorkspace.16'), prompt: tx('s.sessions.NewSessionWorkspace.17') },
  { title: tx('s.sessions.NewSessionWorkspace.18'), detail: tx('s.sessions.NewSessionWorkspace.19'), prompt: tx('s.sessions.NewSessionWorkspace.20') },
];

function NewSessionPermissionControl({ settings, onSettingChange, providerCatalog }) {
  const policy = settingsExecutionPolicy(settings);
  const presets = executionPolicyPresets(providerCatalog, settings.provider, policy);
  const selected = presets.find(item => item.value === executionPolicyValue(policy)) || presets[0];
  return (
    <div className="composer-embedded-select danger">
      <ShieldAlert size={13} />
      <span>{selected?.label || tx('s.sessions.NewSessionWorkspace.21')}</span>
      <select
        value={selected?.value || ''}
        onChange={(event) => {
          const next = applyExecutionPolicy(settings, policyFromValue(event.target.value));
          onSettingChange('executionPolicy', next.executionPolicy);
          onSettingChange('sandbox', next.sandbox);
          onSettingChange('approvalPolicy', next.approvalPolicy);
        }}
      >
        {presets.map(option => <option disabled={option.disabled} key={option.id} value={option.value}>{option.label}{option.disabled ? tx('s.sessions.NewSessionWorkspace.22') : ''}</option>)}
      </select>
    </div>
  );
}

function NewSessionComposerActions({ settings, models, modelsError, modelsLoading, sending, canSubmit, onModelChange, onServiceTierChange, onSubmit }) {
  const modelOptions = availableProviderModels(models);
  const selectedModel = availableProviderModelValue(settings.model, modelOptions);
  const tierOptions = serviceTierOptions(effectiveModelForSettings({ ...settings, model: selectedModel }, modelOptions), settings.serviceTier);
  return (
    <>
      <div className="composer-embedded-select" title={modelsError ? tx('s.sessions.NewSessionWorkspace.23', { modelsError }) : tx('s.sessions.NewSessionWorkspace.24')}>
        <Brain size={13} />
        <span>{modelsLoading ? tx('s.sessions.NewSessionWorkspace.25') : selectedModel ? compactModelName(selectedModel) : tx('s.sessions.NewSessionWorkspace.26', { projectProviderLabel: projectProviderLabel(settings.provider) })}</span>
        <select aria-label={tx('s.sessions.NewSessionWorkspace.24')} disabled={modelsLoading} value={selectedModel} onChange={(event) => onModelChange(event.target.value)}>
          <option value="">{projectProviderLabel(settings.provider)} {tx('s.sessions.NewSessionWorkspace.27')}</option>
          {modelOptions.map((model) => (
            <option key={model.id || model.model} value={model.id || model.model}>
              {compactModelName(modelLabel(model))}
            </option>
          ))}
        </select>
      </div>
      {providerSupportsServiceTier(settings.provider) ? <div className="composer-embedded-select">
        <Gauge size={13} />
        <span>{serviceTierLabel(settings, models)}</span>
        <select value={settings.serviceTier || ''} onChange={(event) => onServiceTierChange(event.target.value)}>
          {tierOptions.map((tier) => (
            <option key={tier.value || 'standard'} value={tier.value}>{tier.shortLabel || tier.label}</option>
          ))}
        </select>
      </div> : null}
      <button
        type="button"
        className="composer-circle-submit"
        disabled={sending || !canSubmit}
        onClick={onSubmit}
        title={tx('s.sessions.NewSessionWorkspace.28')}
      >
        {sending ? <Loader2 className="animate-spin" size={16} /> : <ArrowUp size={16} strokeWidth={2} />}
      </button>
    </>
  );
}

function compactModelName(value) {
  return String(value || '')
    .replace(/^gpt[-\s]*/i, '')
    .replace(/^GPT[-\s]*/i, '')
    .replace(/-/g, ' ')
    .trim();
}

function effectiveModelForSettings(settings, models) {
  return models.find((model) => model.id === settings.model || model.model === settings.model)
    || models.find((model) => model.isDefault)
    || models[0]
    || null;
}

function serviceTierLabel(settings, models) {
  const options = serviceTierOptions(effectiveModelForSettings(settings, models), settings.serviceTier);
  const option = options.find((item) => item.value === (settings.serviceTier || ''));
  return option?.shortLabel || option?.label || tx('s.sessions.NewSessionWorkspace.29');
}
