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
import './CodeAgentsPanel.css';

const AGENT_DESCRIPTIONS = Object.freeze({
  codex: 'Codex CLI / Codex App 执行器',
  claude: 'Claude Code CLI / Claude Agent SDK 执行器',
  'pi-coding-agent': 'Pi Coding Agent RPC 执行器',
  qoder: 'Qoder Agent SDK / qodercli 执行器',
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
      .catch(error => setNodes({ error: error.message || '读取节点失败', items: [] }));
    try {
      const [response, runnerSettings] = await Promise.all([
        discover ? systemApi.discoverCodeAgents() : systemApi.getCodeAgents(),
        systemApi.getRunnerSettings(),
      ]);
      setState({ agents: Array.isArray(response?.agents) ? response.agents : [], error: '', loading: false, runnerSettings });
    } catch (error) {
      setState(current => ({ ...current, error: error.message || '读取 Code Agents 失败', loading: false }));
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
      setState(current => ({ ...current, error: error.message || '更新 Code Agent 失败' }));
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
        message.warning('Codex 运行方式已保存；请在当前会话结束后再次选择，或重启服务完成切换');
      } else {
        message.success(`新的 Codex 任务将使用 ${mode === 'app' ? 'Codex App' : 'Codex CLI'}`);
      }
    } catch (error) {
      setState(current => ({ ...current, error: error.message || '更新 Codex app-server 失败' }));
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
        message.warning('已保存；当前有运行中的 Codex 会话，结束后再保存一次或重启服务后生效');
      } else {
        message.success('Codex 命令已保存');
      }
    } catch (error) {
      setState(current => ({ ...current, error: error.message || '保存 Codex 命令失败' }));
    } finally {
      setBusyAgentID('');
    }
  };

  const remoteGroups = remoteCodeAgentGroups(nodes.items, state.agents);

  return (
    <section className="code-agents-panel">
      <header className="code-agents-header">
        <h3>编程工具</h3>
        <button className="btn btn-secondary" disabled={state.loading || Boolean(busyAgentID)} onClick={() => load(true)} type="button">
          <RefreshCw className={state.loading ? 'spin-animation' : ''} size={15} /> 重新检测
        </button>
      </header>

      {state.error ? <div className="code-agents-error" role="alert">{state.error}</div> : null}
      {remoteGroups.length > 0 ? <span className="ds-mono-label">本机 · Hub</span> : null}
      <div className="code-agents-list">
        {state.agents.map(agent => (
          <CodeAgentRow
            agent={agent}
            busy={busyAgentID === agent.id || (agent.id === 'codex' && busyAgentID === 'codex-backend')}
            key={agent.id}
            onSaveCodexCommands={saveCodexCommands}
            onSelectCodexBackend={selectCodexBackend}
            onAgents={response => setState(current => ({ ...current, agents: Array.isArray(response?.agents) ? response.agents : current.agents }))}
            onToggle={toggle}
            runnerSettings={state.runnerSettings}
          />
        ))}
        {!state.loading && state.agents.length === 0 ? <div className="code-agents-empty">尚未检测到可用的编程工具。安装并登录后，点击“重新检测”。</div> : null}
      </div>
      {nodes.error ? <div className="code-agents-error" role="alert">{nodes.error}</div> : null}
      {remoteGroups.map(group => <RemoteNodeAgents group={group} key={group.id} onChanged={() => load()} />)}
    </section>
  );
}

// 远程工具只读展示：安装、登录与启停在节点机器上完成，节点重连后自动更新。
function RemoteNodeAgents({ group, onChanged }) {
  return (
    <section aria-label={`节点 ${group.name} 的编程工具`} className="code-agents-remote">
      <div className="code-agent-title">
        <span className="ds-mono-label">远程节点</span>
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
              <p>{AGENT_DESCRIPTIONS[agent.id] || agent.id} · 运行在节点 {group.name}</p>
              {agent.detail ? <small>{agent.detail}</small> : null}
              {agent.reason && !(agent.id === 'claude' && agent.mode === 'herdr') ? <small>{agent.reason}</small> : null}
              {agent.id === 'claude' ? <RemoteClaudeControls mode={agent.mode} nodeId={group.id} nodeName={group.name} onChanged={onChanged} online={group.online} reason={agent.reason} /> : null}
            </div>
          </article>
        ))}
        {group.agents.length === 0 ? <div className="code-agents-empty">节点尚未上报编程工具。在节点上安装并登录后重启 xuanwu node。</div> : null}
      </div>
    </section>
  );
}

function CodeAgentRow({ agent, busy, onAgents, onSaveCodexCommands, onSelectCodexBackend, onToggle, runnerSettings }) {
  const available = agent.enabled && agent.submittable;
  const status = agent.enabled ? (available ? '可用' : '未就绪') : '已停用';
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
        {agent.id === 'claude' ? <ClaudeModeSelector busy={busy || !agent.enabled} currentMode={agent.runtime?.mode} onSaved={onAgents} save={systemApi.setClaudeMode} /> : null}
        {agent.id === 'claude' && agent.enabled && isHerdrRuntime(agent.runtime) ? <LocalHerdrDetails runtime={agent.runtime} /> : null}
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
        <Power size={14} /> {busy ? '处理中…' : agent.enabled ? '停用' : '启用'}
      </button>
    </article>
  );
}

function QoderDiagnostics({ runtime }) {
  const platform = runtime?.platform_profile || {};
  const diagnostics = [
    ['CLI', runtime?.executable_ready ? platform.cli_version || '已就绪' : platform.cli_version || '不可用'],
    ['SDK', platform.sdk_ready === false ? '不可用' : platform.sdk_version || runtime?.version || '未知'],
    ['认证', runtime?.auth_configured ? `${runtime.auth_mode || 'configured'} · ${runtime.auth_source || 'configured'}` : runtime?.auth_mode ? `${runtime.auth_mode} · 未配置` : '未配置'],
    ['协议', platform.protocol_status ? `${platform.protocol_status}${platform.protocol_version ? ` · ${platform.protocol_version}` : ''}` : '未知'],
  ];
  return (
    <dl className="code-agent-diagnostics" aria-label="Qoder runtime diagnostics">
      {diagnostics.map(([label, value]) => (
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
      ))}
    </dl>
  );
}

function CodexBackendSelector({ busy, onSelect, settings }) {
  const choices = codexBackendChoices(settings || {});
  return (
    <div className="codex-backend-selector">
      <div className="codex-backend-heading">
        <strong>Codex 运行方式</strong>
        <span>选择新任务使用 Codex CLI 还是 Codex App，已有会话记录会保留。</span>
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
              {choice.active ? <em>当前默认</em> : null}
            </span>
            <span>{choice.description}</span>
            <small className={choice.status.ready ? 'ready' : ''}>
              {choice.status.ready ? '可用' : '未就绪'} · {choice.status.detail}
            </small>
          </button>
        ))}
      </div>
      <p className="codex-backend-note">切换只影响新的任务和会话，已有会话不迁移；所选方式不可用时任务会报错，不会自动改用另一种。</p>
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
        <span>当前生效命令</span>
        <code>{settings.codex_effective_command || '—'}</code>
      </div>
      {settings.codex_cli_status ? (
        <div className="codex-runtime-fact">
          <span>CLI 检测</span>
          <strong className={settings.codex_cli_status.available ? 'ready' : ''}>{settings.codex_cli_status.available ? '可用' : '未找到'}</strong>
          <small>{[settings.codex_cli_status.version, settings.codex_cli_status.path || settings.codex_cli_status.error].filter(Boolean).join(' · ')}</small>
        </div>
      ) : null}
      {appStatus ? (
        <div className="codex-runtime-fact">
          <span>App 检测</span>
          <strong className={appStatus.installed ? 'ready' : ''}>{appStatus.installed ? '已安装' : '未找到'} · {appStatus.running ? '正在运行' : '未运行'}</strong>
          {appSelected && !appStatus.running ? (
            <small className="warning"><AlertTriangle size={13} /> 已选择 App：关闭 Codex App 或集成不可用时，新任务会失败。</small>
          ) : null}
        </div>
      ) : null}
      <details className="codex-runtime-more">
        <summary>更多选项</summary>
        <form onSubmit={(event) => { event.preventDefault(); onSave(draft); }}>
          <label><span>CLI server command</span><input className="form-control" disabled={busy} onChange={event => setDraft(current => ({ ...current, cli: event.target.value }))} value={draft.cli} /></label>
          <label><span>App server command</span><input className="form-control" disabled={busy} onChange={event => setDraft(current => ({ ...current, app: event.target.value }))} value={draft.app} /></label>
          <div><button className="btn btn-secondary" disabled={busy || !changed} type="submit"><Save size={14} /> 保存命令</button></div>
        </form>
      </details>
    </div>
  );
}
