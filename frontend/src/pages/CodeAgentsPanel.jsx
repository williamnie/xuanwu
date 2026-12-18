import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, CircleAlert, Monitor, Power, RefreshCw, Save, Terminal } from 'lucide-react';
import { nodesApi } from '../api/nodes.js';
import { systemApi } from '../api/system.js';
import { message } from '../store/toastStore.js';
import { codexBackendChoices, codexBackendUpdatePayload } from '../utils/codexBackends.js';
import { remoteCodeAgentGroups } from './remoteNodesModel.js';
import { isHerdrRuntime } from './nativeTerminalModel.js';
import { LocalHerdrDetails, RemoteClaudeControls } from './NativeTerminalDetails.jsx';
import { ClaudeModeSelector } from './ClaudeModeSelector.jsx';
import { AntigravityDiagnostics, QoderDiagnostics } from './CodeAgentDiagnostics.jsx';
import './CodeAgentsPanel.css';
import { tx } from '../i18n/tx.js';

const AGENT_DESCRIPTIONS = Object.freeze({
  codex: tx('s.CodeAgentsPanel.1'),
  claude: tx('s.CodeAgentsPanel.2'),
  'pi-coding-agent': tx('s.CodeAgentsPanel.3'),
  qoder: tx('s.CodeAgentsPanel.4'),
  antigravity: tx('s.CodeAgentsPanel.5'),
});

export default function CodeAgentsPanel() {
  const [state, setState] = useState({ agents: [], error: '', loading: true, runnerSettings: null });
  const [nodes, setNodes] = useState({ error: '', items: [] });
  const [busyAgentID, setBusyAgentID] = useState('');

  const load = useCallback(async (discover = false) => {
    setState(current => ({ ...current, error: '', loading: true }));
    // 节点列表单独加载，读取失败不影响本机工具。
    nodesApi.listNodes({ fresh: discover })
      .then(result => setNodes({ error: '', items: Array.isArray(result?.nodes) ? result.nodes : [] }))
      .catch(error => setNodes({ error: error.message || tx('s.CodeAgentsPanel.6'), items: [] }));
    try {
      const [response, runnerSettings] = await Promise.all([
        discover ? systemApi.discoverCodeAgents() : systemApi.getCodeAgents(),
        systemApi.getRunnerSettings(),
      ]);
      setState({ agents: Array.isArray(response?.agents) ? response.agents : [], error: '', loading: false, runnerSettings });
    } catch (error) {
      setState(current => ({ ...current, error: error.message || tx('s.CodeAgentsPanel.7'), loading: false }));
    }
  }, []);

  // 首屏读取已有检测结果；全量 CLI 探测仅由“重新检测”触发。
  useEffect(() => { load(); }, [load]);

  const toggle = async (agent) => {
    setBusyAgentID(agent.id);
    setState(current => ({ ...current, error: '' }));
    try {
      const response = await systemApi.updateCodeAgent(agent.id, !agent.enabled);
      setState(current => ({ ...current, agents: Array.isArray(response?.agents) ? response.agents : [], error: '', loading: false }));
    } catch (error) {
      setState(current => ({ ...current, error: error.message || tx('s.CodeAgentsPanel.8') }));
    } finally {
      setBusyAgentID('');
    }
  };

  const selectCodexBackend = async (mode) => {
    setBusyAgentID('codex-backend');
    setState(current => ({ ...current, error: '' }));
    try {
      const runnerSettings = await systemApi.updateRunnerSettings(codexBackendUpdatePayload(mode));
      const response = await systemApi.discoverCodeAgents();
      setState({ agents: Array.isArray(response?.agents) ? response.agents : [], error: '', loading: false, runnerSettings });
      if (runnerSettings?.runtime_apply?.codexTransport === 'deferred_active_sessions') {
        message.warning(tx('s.CodeAgentsPanel.9'));
      } else {
        message.success(tx('s.CodeAgentsPanel.10', { value: mode === 'app' ? 'Codex App' : 'Codex CLI' }));
      }
    } catch (error) {
      setState(current => ({ ...current, error: error.message || tx('s.CodeAgentsPanel.11') }));
    } finally {
      setBusyAgentID('');
    }
  };

  // 只提交两个命令字段；后端按字段合并，运行方式与并发数保持不变。
  const saveCodexCommands = async (commands) => {
    setBusyAgentID('codex-backend');
    setState(current => ({ ...current, error: '' }));
    try {
      const runnerSettings = await systemApi.updateRunnerSettings({
        codex_app_command: commands.app,
        codex_cli_command: commands.cli,
      });
      setState(current => ({ ...current, runnerSettings }));
      if (runnerSettings?.runtime_apply?.codexTransport === 'deferred_active_sessions') {
        message.warning(tx('s.CodeAgentsPanel.12'));
      } else {
        message.success(tx('s.CodeAgentsPanel.13'));
      }
    } catch (error) {
      setState(current => ({ ...current, error: error.message || tx('s.CodeAgentsPanel.14') }));
    } finally {
      setBusyAgentID('');
    }
  };

  const remoteGroups = remoteCodeAgentGroups(nodes.items, state.agents);

  return (
    <section className="code-agents-panel">
      <header className="code-agents-header">
        <h3>{tx('s.CodeAgentsPanel.15')}</h3>
        <button className="btn btn-secondary" disabled={state.loading || Boolean(busyAgentID)} onClick={() => load(true)} type="button">
          <RefreshCw className={state.loading ? 'spin-animation' : ''} size={15} /> {tx('s.CodeAgentsPanel.16')}</button>
      </header>

      {state.error ? <div className="code-agents-error" role="alert">{state.error}</div> : null}
      {remoteGroups.length > 0 ? <span className="ds-mono-label">{tx('s.CodeAgentsPanel.17')}</span> : null}
      <div className="code-agents-list">
        {state.agents.map(agent => (
          <CodeAgentRow
            agent={agent}
            busy={busyAgentID === agent.id || (agent.id === 'codex' && busyAgentID === 'codex-backend')}
            key={agent.id}
            onSaveCodexCommands={saveCodexCommands}
            onSelectCodexBackend={selectCodexBackend}
            onAgents={response => setState(current => ({ ...current, agents: Array.isArray(response?.agents) ? response.agents : current.agents }))}
            onHerdrInstalled={() => load()}
            onToggle={toggle}
            runnerSettings={state.runnerSettings}
          />
        ))}
        {!state.loading && state.agents.length === 0 ? <div className="code-agents-empty">{tx('s.CodeAgentsPanel.18')}</div> : null}
      </div>
      {nodes.error ? <div className="code-agents-error" role="alert">{nodes.error}</div> : null}
      {remoteGroups.map(group => <RemoteNodeAgents group={group} key={group.id} onChanged={() => load()} />)}
    </section>
  );
}

// 远程工具只读展示：安装、登录与启停在节点机器上完成，节点重连后自动更新。
function RemoteNodeAgents({ group, onChanged }) {
  return (
    <section aria-label={tx('s.CodeAgentsPanel.19', { name: group.name })} className="code-agents-remote">
      <div className="code-agent-title">
        <span className="ds-mono-label">{tx('s.CodeAgentsPanel.20')}</span>
        <strong>{group.name}</strong>
        <span className={group.status.tone === 'success' ? 'available' : ''}>{group.status.label}</span>
      </div>
      <div className="code-agents-list">
        {group.agents.map(agent => (
          <article className="code-agent-row" key={agent.id}>
            <div className={`code-agent-status ${agent.available ? 'available' : ''}`}>
              {agent.available ? <CheckCircle2 size={16} /> : <CircleAlert size={16} />}
            </div>
            <div className="code-agent-copy">
              <div className="code-agent-title">
                <strong>{agent.label}</strong>
                <span className={agent.available ? 'available' : ''}>{agent.status}</span>
              </div>
              <p>{AGENT_DESCRIPTIONS[agent.id] || agent.id} {tx('s.CodeAgentsPanel.21')} {group.name}</p>
              {agent.detail ? <small>{agent.detail}</small> : null}
              {agent.reason && !(agent.id === 'claude' && agent.mode === 'herdr') ? <small>{agent.reason}</small> : null}
              {agent.id === 'claude' ? <RemoteClaudeControls mode={agent.mode} nodeId={group.id} nodeName={group.name} onChanged={onChanged} online={group.online} reason={agent.reason} /> : null}
            </div>
          </article>
        ))}
        {group.agents.length === 0 ? <div className="code-agents-empty">{tx('s.CodeAgentsPanel.22')}</div> : null}
      </div>
    </section>
  );
}

function CodeAgentRow({ agent, busy, onAgents, onHerdrInstalled, onSaveCodexCommands, onSelectCodexBackend, onToggle, runnerSettings }) {
  const available = agent.enabled && agent.submittable;
  const status = agent.enabled ? (available ? tx('s.CodeAgentsPanel.23') : tx('s.CodeAgentsPanel.24')) : tx('s.CodeAgentsPanel.25');
  return (
    <article className="code-agent-row">
      <div className={`code-agent-status ${available ? 'available' : ''}`}>
        {available ? <CheckCircle2 size={16} /> : <CircleAlert size={16} />}
      </div>
      <div className="code-agent-copy">
        <div className="code-agent-title">
          <strong>{agent.label || agent.id}</strong>
          <span className={available ? 'available' : ''}>{status}</span>
        </div>
        <p>{AGENT_DESCRIPTIONS[agent.id] || agent.id}</p>
        {agent.enabled && !available && agent.readiness_reason && !(agent.id === 'claude' && isHerdrRuntime(agent.runtime)) ? <small>{agent.readiness_reason}</small> : null}
        {agent.id === 'qoder' ? <QoderDiagnostics runtime={agent.runtime} /> : null}
        {agent.id === 'antigravity' ? <AntigravityDiagnostics runtime={agent.runtime} /> : null}
        {agent.id === 'claude' ? <ClaudeModeSelector busy={busy || !agent.enabled} currentMode={agent.runtime?.mode} onSaved={onAgents} save={systemApi.setClaudeMode} /> : null}
        {agent.id === 'claude' && agent.enabled && isHerdrRuntime(agent.runtime) ? <LocalHerdrDetails onChanged={onHerdrInstalled} runtime={agent.runtime} /> : null}
        {agent.id === 'codex' ? (
          <>
            <CodexBackendSelector busy={busy || !agent.enabled} onSelect={onSelectCodexBackend} settings={runnerSettings} />
            <CodexRuntimeDetails busy={busy} onSave={onSaveCodexCommands} settings={runnerSettings} />
          </>
        ) : null}
      </div>
      <button
        className="btn btn-secondary"
        disabled={busy}
        onClick={() => onToggle(agent)}
        type="button"
      >
        <Power size={14} /> {busy ? tx('s.CodeAgentsPanel.26') : agent.enabled ? tx('s.CodeAgentsPanel.27') : tx('s.CodeAgentsPanel.28')}
      </button>
    </article>
  );
}

function CodexBackendSelector({ busy, onSelect, settings }) {
  const choices = codexBackendChoices(settings || {});
  return (
    <div className="codex-backend-selector">
      <div className="codex-backend-heading">
        <strong>{tx('s.CodeAgentsPanel.29')}</strong>
        <span>{tx('s.CodeAgentsPanel.30')}</span>
      </div>
      <div className="codex-backend-options">
        {choices.map(choice => (
          <button
            aria-pressed={choice.active}
            className={`codex-backend-option ${choice.active ? 'active' : ''}`}
            disabled={busy || choice.active || !choice.status.ready}
            key={choice.id}
            onClick={() => onSelect(choice.id)}
            type="button"
          >
            <span className="codex-backend-option-title">
              {choice.id === 'app' ? <Monitor size={15} /> : <Terminal size={15} />}
              <strong>{choice.label}</strong>
              {choice.active ? <em>{tx('s.CodeAgentsPanel.31')}</em> : null}
            </span>
            <span>{choice.description}</span>
            <small className={choice.status.ready ? 'ready' : ''}>
              {choice.status.ready ? tx('s.CodeAgentsPanel.23') : tx('s.CodeAgentsPanel.24')} · {choice.status.detail}
            </small>
          </button>
        ))}
      </div>
      <p className="codex-backend-note">{tx('s.CodeAgentsPanel.32')}</p>
    </div>
  );
}

function CodexRuntimeDetails({ busy, onSave, settings }) {
  const [draft, setDraft] = useState({ app: '', cli: '' });
  useEffect(() => {
    setDraft({ app: settings?.codex_app_command || '', cli: settings?.codex_cli_command || '' });
  }, [settings?.codex_app_command, settings?.codex_cli_command]);
  if (!settings) return null;
  const appStatus = settings.codex_app_status;
  const appSelected = settings.codex_server_mode === 'app';
  const changed = draft.app !== (settings.codex_app_command || '') || draft.cli !== (settings.codex_cli_command || '');
  return (
    <div className="codex-runtime-details">
      <div className="codex-runtime-fact">
        <span>{tx('s.CodeAgentsPanel.33')}</span>
        <code>{settings.codex_effective_command || '—'}</code>
      </div>
      {settings.codex_cli_status ? (
        <div className="codex-runtime-fact">
          <span>{tx('s.CodeAgentsPanel.34')}</span>
          <strong className={settings.codex_cli_status.available ? 'ready' : ''}>{settings.codex_cli_status.available ? tx('s.CodeAgentsPanel.23') : tx('s.CodeAgentsPanel.35')}</strong>
          <small>{[settings.codex_cli_status.version, settings.codex_cli_status.path || settings.codex_cli_status.error].filter(Boolean).join(' · ')}</small>
        </div>
      ) : null}
      {appStatus ? (
        <div className="codex-runtime-fact">
          <span>{tx('s.CodeAgentsPanel.36')}</span>
          <strong className={appStatus.installed ? 'ready' : ''}>{appStatus.installed ? tx('s.CodeAgentsPanel.37') : tx('s.CodeAgentsPanel.35')} · {appStatus.running ? tx('s.CodeAgentsPanel.38') : tx('s.CodeAgentsPanel.39')}</strong>
          {appSelected && !appStatus.running ? (
            <small className="warning"><AlertTriangle size={13} /> {tx('s.CodeAgentsPanel.40')}</small>
          ) : null}
        </div>
      ) : null}
      <details className="codex-runtime-more">
        <summary>{tx('s.CodeAgentsPanel.41')}</summary>
        <form onSubmit={(event) => { event.preventDefault(); onSave(draft); }}>
          <label><span>CLI server command</span><input className="form-control" disabled={busy} onChange={event => setDraft(current => ({ ...current, cli: event.target.value }))} value={draft.cli} /></label>
          <label><span>App server command</span><input className="form-control" disabled={busy} onChange={event => setDraft(current => ({ ...current, app: event.target.value }))} value={draft.app} /></label>
          <div><button className="btn btn-secondary" disabled={busy || !changed} type="submit"><Save size={14} /> {tx('s.CodeAgentsPanel.42')}</button></div>
        </form>
      </details>
    </div>
  );
}
