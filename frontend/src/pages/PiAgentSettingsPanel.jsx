import { credentialReady, sourceForForm } from './piCredentialSource.js';
import { GENERIC_OAUTH_API } from './piSubscriptionLogin.js';
import { CheckCircle2, CircleDashed, RefreshCw } from 'lucide-react';
import { useI18n } from '../i18n/context.js';
import { PanelLoader } from '../components/TurtleLoader';
import { usePiAgentSettingsState } from './piAgentSettingsState';
import { ProviderConnectionSettings } from './PiProviderConnectionSettings.jsx';
import { connectionApiLabel } from './piProviderConnectionLabels.js';
import { SupervisorBehaviorSettings } from './PiSupervisorBehaviorSettings.jsx';
import { ModelPolicySettings } from './PiModelPolicySettings.jsx';
import { BudgetSettings } from './PiBudgetSettings.jsx';
import './PiAgentSettingsPanel.css';
export { CodexLoginReuse } from './PiCodexOAuthPanel.jsx';
import './settings-styles/more-disclosure.css';
import { tx } from '../i18n/tx.js';

export default function PiAgentSettingsPanel() {
  const state = usePiAgentSettingsState();
  return (
    <section className="supervisor-settings-panel">
      <PanelHeader loading={state.loading} onRefresh={state.loadSettings} />
      {state.loading ? <PanelLoader label={tx('s.PiAgentSettingsPanel.1')} /> : <SupervisorSettingsForm state={state} />}
    </section>
  );
}

function SupervisorSettingsForm({ state }) {
  return (
    <>
      <SupervisorReadiness state={state} />
      <ConfigurationStage
        description={tx('s.PiAgentSettingsPanel.2')}
        index="01"
        title={tx('s.PiAgentSettingsPanel.3')}
      >
        <ProviderConnectionSettings state={state} />
      </ConfigurationStage>
      <ConfigurationStage
        description={tx('s.PiAgentSettingsPanel.4')}
        index="02"
        title={tx('s.PiAgentSettingsPanel.5')}
      >
        <ModelPolicySettings state={state} />
      </ConfigurationStage>
      <ConfigurationStage
        description={tx('s.PiBudgetSettings.stageDescription')}
        index="03"
        title={tx('s.PiBudgetSettings.stageTitle')}
      >
        <BudgetSettings state={state} />
      </ConfigurationStage>
      <ConfigurationStage
        description={tx('s.PiAgentSettingsPanel.6')}
        index="04"
        title={tx('s.PiAgentSettingsPanel.7')}
      >
        <SupervisorBehaviorSettings state={state} />
      </ConfigurationStage>
    </>
  );
}

export function SupervisorReadiness({ state }) {
  const { t } = useI18n();
  // 订阅连接（非 Codex）没有模型连接配置，登录成功即算已连接。
  const connectionSaved = Boolean(state.selectedProvider)
    || (state.form.api === GENERIC_OAUTH_API && credentialReady(state.form, state.oauthStatus, state.subscriptionStatuses));
  const modelSelected = Boolean(state.form.modelId.trim());
  return (
    <div className="supervisor-readiness" aria-label="Xuanwu assistant readiness">
      <ReadinessItem label="Connection" ready={connectionSaved} value={sourceForForm(state.form) === 'codex_login' ? t('credential.reuse') : connectionSaved ? connectionApiLabel(state.form.api) : tx('s.PiAgentSettingsPanel.8')} />
      <ReadinessItem label="Model" ready={modelSelected} value={modelSelected ? state.form.modelId : tx('s.PiAgentSettingsPanel.9')} />
      <ReadinessItem label={tx('s.PiAgentSettingsPanel.10')} ready={state.form.enabled} value={state.form.enabled ? tx('s.PiAgentSettingsPanel.11') : tx('s.PiAgentSettingsPanel.12')} />
    </div>
  );
}

function ReadinessItem({ label, ready, value }) {
  return (
    <div className={`supervisor-readiness-item ${ready ? 'ready' : ''}`}>
      {ready ? <CheckCircle2 size={13} /> : <CircleDashed size={13} />}
      <span><small>{label}</small><strong>{value}</strong></span>
    </div>
  );
}

function ConfigurationStage({ children, description, index, title }) {
  return (
    <section className="settings-configuration-stage supervisor-configuration-stage">
      <header className="settings-stage-header">
        <span>{index}</span>
        <div><h3>{title}</h3><p>{description}</p></div>
      </header>
      <div className="settings-stage-content">{children}</div>
    </section>
  );
}

function PanelHeader({ loading, onRefresh }) {
  return (
    <div className="supervisor-settings-header">
      <h3>{tx('s.PiAgentSettingsPanel.10')}</h3>
      <button className="btn btn-secondary" onClick={onRefresh} disabled={loading} type="button">
        <RefreshCw size={14} className={loading ? 'spin-animation' : ''} /> {tx('s.PiAgentSettingsPanel.13')}</button>
    </div>
  );
}
