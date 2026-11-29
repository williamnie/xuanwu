import { connectorsApi } from '../api/connectors.js';
import { useEffect, useMemo, useState } from 'react';
import { PlugZap, RefreshCw, ShieldCheck } from 'lucide-react';
import { message } from '../store/toastStore';
import { mcpServerLifecycleStates } from '../utils/mcpLifecycle.js';
import { RemoteSignIn, SecretsForm } from './PiMcpServerAccess.jsx';
import { disconnectSignIn, finishSignIn, saveServerSecrets, startSignIn } from './piMcpServerAccessActions.js';
import { ManualServerForm } from './PiMcpManualServerForm.jsx';
import './PiMcpManagementPanel.css';

const emptyForm = { args: '', command: '', envKeys: '', headers: '', name: '', type: 'stdio', url: '' };
const redactedText = '[redacted]';

export default function PiMcpManagementPanel({ embedded = false }) {
  const state = useMcpManagementState();
  const installed = state.servers.filter((server) => server.source === 'pi_proposal');
  const detected = state.servers.filter((server) => server.source !== 'manual' && server.source !== 'pi_proposal');
  const manual = state.servers.filter((server) => server.source === 'manual');
  return (
    <section className={`${embedded ? 'pi-mcp-management-panel' : 'glass-card'} pi-mcp-panel`}>
      <PanelHeader embedded={embedded} loading={state.loading} onRefresh={state.loadAll} onScan={state.scan} scanning={state.scanning} />
      <Notice error={state.error} />
      <Sources sources={state.sources} />
      {installed.length > 0 && <ServerGroup title="玄武安装的 MCP servers" servers={installed} state={state} showForget />}
      <ServerGroup title="Detected MCP servers" servers={detected} state={state} />
      <ManualServerForm form={state.form} saving={state.saving} setForm={state.setForm} submit={state.addManualServer} />
      <ServerGroup title="Manual MCP servers" servers={manual} state={state} showForget />
      <Capabilities capabilities={state.capabilities} onToggle={state.toggleCapability} />
      <ApprovalGrants grants={state.approvalGrants} onRevoke={state.revokeGrant} />
    </section>
  );
}

function useMcpManagementState() {
  const [approvalGrants, setApprovalGrants] = useState([]);
  const [capabilities, setCapabilities] = useState([]);
  const [error, setError] = useState('');
  const [form, setForm] = useState(emptyForm);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [servers, setServers] = useState([]);
  const [sources, setSources] = useState([]);
  const loadAll = () => loadMcpState({ setApprovalGrants, setCapabilities, setError, setLoading, setServers, setSources });
  const scan = () => scanMcp({ loadAll, setError, setScanning });
  const addManualServer = (event) => createManualServer(event, { form, loadAll, setError, setForm, setSaving });
  const toggleServer = (server) => patchServer(server.id, { enabled: !server.enabled }, { loadAll, setError });
  const setApprovalMode = (server, approvalMode) => patchServer(server.id, { approval_mode: approvalMode }, { loadAll, setError });
  const introspectServer = (server) => introspectServerCapabilities(server.id, { loadAll, setError });
  const forgetServer = (server) => forgetDisabledServer(server, { loadAll, setError });
  const toggleCapability = (capability) => patchCapability(capability.id, { enabled: !capability.enabled }, { loadAll, setError });
  const revokeGrant = (grant) => revokeApprovalGrant(grant.id, { loadAll, setError });
  const signIn = (server) => startSignIn(server, { loadAll, setError });
  const completeSignIn = (server, redirectedURL) => finishSignIn(server, redirectedURL, { loadAll, setError });
  const signOut = (server) => disconnectSignIn(server, { loadAll, setError });
  const saveSecrets = (server, values) => saveServerSecrets(server, values, { loadAll, setError });
  useEffect(() => { loadAll(); }, []);
  return { addManualServer, approvalGrants, capabilities, completeSignIn, error, form, forgetServer, introspectServer, loadAll, loading, revokeGrant, saveSecrets, saving, scan, scanning, servers, setApprovalMode, setForm, signIn, signOut, sources, toggleCapability, toggleServer };
}

function PanelHeader({ embedded, loading, onRefresh, onScan, scanning }) {
  const Heading = embedded ? 'h3' : 'h2';
  return (
    <div className="pi-mcp-panel__header">
      <div>
        <Heading className="pi-mcp-panel__heading">
          <PlugZap size={16} color="var(--primary)" /> MCP discovery & access
        </Heading>
        <p className="pi-mcp-panel__description">
          发现不等于启用；玄武助手只会使用你显式启用的 server 和 capability，secret/env/header 始终显示为 {redactedText}。
        </p>
      </div>
      <div className="pi-mcp-panel__actions">
        <button className="btn btn-secondary" disabled={loading || scanning} onClick={onRefresh} type="button"><RefreshCw size={14} /> Refresh</button>
        <button className="btn btn-secondary" disabled={scanning} onClick={onScan} type="button">{scanning ? 'Scanning...' : 'Scan local MCP configs'}</button>
      </div>
    </div>
  );
}

function Notice({ error }) {
  return (
    <div className="pi-mcp-panel__notice">
      <strong><ShieldCheck size={15} /> 安全边界</strong>
      <div className={`pi-mcp-panel__notice-copy${error ? ' is-error' : ''}`}>
        {error || '扫描只读取 allowlisted 配置文件。stdio 与 HTTP/SSE server 都保持常驻连接；需要登录的远程 server 用「授权登录」，令牌只存在中心机器上。'}
      </div>
    </div>
  );
}

function Sources({ sources }) {
  if (!sources.length) return null;
  return (
    <div className="pi-mcp-panel__source-grid">
      {sources.map((source) => <SourceCard key={source.id} source={source} />)}
    </div>
  );
}

function SourceCard({ source }) {
  const visible = (source.paths || []).filter((path) => path.exists).length;
  return (
    <div className="pi-mcp-panel__mini-card">
      <strong>{source.id}</strong>
      <span className="pi-mcp-panel__muted">{visible ? `${visible} 个本机来源可见` : '未发现本机配置文件'}</span>
    </div>
  );
}

function ServerGroup({ servers, showForget = false, state, title }) {
  return (
    <div className="pi-mcp-panel__section">
      <h3 className="pi-mcp-panel__section-title">{title}</h3>
      {servers.length === 0 ? <div className="pi-mcp-panel__muted">暂无记录。</div> : servers.map((server) => <ServerCard key={server.id} server={server} showForget={showForget} state={state} />)}
    </div>
  );
}

function ServerCard({ server, showForget, state }) {
  const lifecycle = mcpServerLifecycleStates(server);
  return (
    <div className="pi-mcp-panel__row-card">
      <div className="pi-mcp-panel__row-main">
        <strong>{server.name || server.id}</strong>
        <div className="pi-mcp-panel__muted">{server.source} · {server.transport_type} · lifecycle {lifecycle.join(' / ')} · readiness {server.readiness || 'not_introspected'}</div>
        <div className="pi-mcp-panel__muted">{approvalModeDescription(server.approval_mode)}</div>
        {server.metadata?.source_url && <div className="pi-mcp-panel__muted">来源 {server.metadata.source_url}</div>}
        <Diagnostics diagnostics={server.diagnostics} />
        <SecretsForm onSave={state.saveSecrets} server={server} />
        <RemoteSignIn server={server} state={state} />
      </div>
      <div className="pi-mcp-panel__actions">
        <label className="pi-mcp-panel__approval-field">
          <span className="ds-mono-label">写入审批</span>
          <select aria-label={`${server.name || server.id} 写入审批模式`} className="form-control" onChange={(event) => state.setApprovalMode(server, event.target.value)} value={server.approval_mode || 'dangerous_only'}>
            <option value="dangerous_only">仅高危操作询问（推荐）</option>
            <option value="every_write">每次写入都询问</option>
            <option value="read_only">只读，禁止写入</option>
          </select>
        </label>
        <button className="btn btn-secondary" onClick={() => state.introspectServer(server)} type="button">Inspect server capabilities</button>
        <button className="btn btn-secondary" onClick={() => state.toggleServer(server)} type="button">{server.enabled ? 'Disable server' : 'Enable for Xuanwu assistant'}</button>
        {showForget && !server.enabled && <button className="btn btn-secondary" onClick={() => state.forgetServer(server)} type="button">Forget</button>}
      </div>
    </div>
  );
}

function Capabilities({ capabilities, onToggle }) {
  const groups = useMemo(() => groupCapabilities(capabilities), [capabilities]);
  return (
    <div className="pi-mcp-panel__section">
      <h3 className="pi-mcp-panel__section-title">Capabilities</h3>
      {Object.entries(groups).map(([label, items]) => <CapabilityGroup key={label} items={items} label={label} onToggle={onToggle} />)}
    </div>
  );
}

function CapabilityGroup({ items, label, onToggle }) {
  if (!items.length) return null;
  return <div className="pi-mcp-panel__capability-group"><strong>{label}</strong>{items.map((capability) => <CapabilityRow capability={capability} key={capability.id} onToggle={onToggle} />)}</div>;
}

function CapabilityRow({ capability, onToggle }) {
  return (
    <div className="pi-mcp-panel__row-card">
      <div>
        <strong>{capability.name}</strong>
        <div className="pi-mcp-panel__muted">{capability.kind} · {capability.permission} · risk {capability.risk_level} · {capability.requires_confirmation ? '需要即时审批' : '按已选权限自动执行'} · {capability.enabled ? 'enabled' : 'disabled'}</div>
      </div>
      <button className="btn btn-secondary" onClick={() => onToggle(capability)} type="button">{capability.enabled ? 'Disable' : 'Enable this capability'}</button>
    </div>
  );
}

function ApprovalGrants({ grants, onRevoke }) {
  if (!grants.length) return null;
  return <div className="pi-mcp-panel__capability-group">
    <h3 className="pi-mcp-panel__section-title">持续授权</h3>
    <div className="pi-mcp-panel__muted">仅来自你在审批卡上选的「以后都允许」；工具定义、权限或传输配置变化后自动失效。</div>
    {grants.map((grant) => <div className="pi-mcp-panel__row-card" key={grant.id}>
      <div><strong>{grant.capability_id}</strong><div className="pi-mcp-panel__muted">{grant.project_id ? `项目 ${grant.project_id}` : '所有对话'} · {grant.granted_by}</div></div>
      <button className="btn btn-secondary" onClick={() => onRevoke(grant)} type="button">撤销持续授权</button>
    </div>)}
  </div>;
}

function approvalModeDescription(mode) {
  if (mode === 'every_write') return '读取自动；每次写入均通过飞书或页面批准。';
  if (mode === 'read_only') return '仅允许读取，任何写入都直接拒绝。';
  return '启用即授权普通写入；删除、公开发布、外部写入等高危操作才询问。';
}

function Diagnostics({ diagnostics = [] }) {
  if (!diagnostics.length) return null;
  return <div className="pi-mcp-panel__muted pi-mcp-panel__diagnostics">{diagnostics.map((item) => item.message || item.code).join(' · ')}</div>;
}

async function loadMcpState(setters) {
  setters.setLoading(true);
  try {
    const [sources, results] = await Promise.all([connectorsApi.getPiMcpDiscoverySources(), connectorsApi.getPiMcpDiscoveryResults()]);
    setters.setSources(sources.sources || []);
    setters.setServers(results.servers || []);
    setters.setCapabilities(results.capabilities || []);
    setters.setApprovalGrants(results.approval_grants || []);
    setters.setError('');
  } catch (err) { setters.setError(err.message || '加载 MCP 管理状态失败'); }
  finally { setters.setLoading(false); }
}

async function revokeApprovalGrant(id, { loadAll, setError }) {
  try { await connectorsApi.revokePiMcpApprovalGrant(id); message.success('持续授权已撤销'); await loadAll(); }
  catch (err) { setError(err.message || '撤销 MCP 持续授权失败'); }
}

async function scanMcp({ loadAll, setError, setScanning }) {
  setScanning(true);
  try { await connectorsApi.scanPiMcpDiscovery({}); message.success('MCP discovery scan 已完成'); await loadAll(); }
  catch (err) { setError(err.message || 'MCP discovery scan 失败'); }
  finally { setScanning(false); }
}

async function createManualServer(event, state) {
  event.preventDefault();
  state.setSaving(true);
  try {
    const form = state.form;
    const transport = form.type === 'stdio'
      ? { args: splitWords(form.args), command: form.command, env: envPlaceholders(form.envKeys), type: 'stdio' }
      : { headers: envPlaceholders(form.headers), type: form.type, url: form.url.trim() };
    await connectorsApi.createPiMcpServer({ name: form.name, transport });
    state.setForm(emptyForm); message.success('Manual MCP server 已添加'); await state.loadAll();
  } catch (err) { state.setError(err.message || '添加 MCP server 失败'); }
  finally { state.setSaving(false); }
}

async function patchServer(id, patch, { loadAll, setError }) {
  try { await connectorsApi.patchPiMcpServer(id, patch); await loadAll(); }
  catch (err) { setError(err.message || '更新 MCP server 失败'); }
}

async function introspectServerCapabilities(id, { loadAll, setError }) {
  try { await connectorsApi.introspectPiMcpServer(id); await loadAll(); }
  catch (err) { setError(err.message || 'Inspect MCP server capabilities 失败'); }
}

async function patchCapability(id, patch, { loadAll, setError }) {
  try { await connectorsApi.patchPiMcpCapability(id, patch); await loadAll(); }
  catch (err) { setError(err.message || '更新 MCP capability 失败'); }
}

async function forgetDisabledServer(server, { loadAll, setError }) {
  if (server.enabled) return;
  try { await connectorsApi.deletePiMcpServer(server.id); await loadAll(); }
  catch (err) { setError(err.message || 'Forget MCP server 失败'); }
}

function groupCapabilities(items) {
  return {
    '只读能力': items.filter((item) => item.read_only),
    '普通写入': items.filter((item) => !item.read_only && item.risk_level !== 'high'),
    '高危或外部写入': items.filter((item) => !item.read_only && item.risk_level === 'high'),
  };
}

function splitWords(value) {
  return value.split(/\s+/).map((item) => item.trim()).filter(Boolean);
}

function envPlaceholders(value) {
  return Object.fromEntries(value.split(/[,\n]+/).map((part) => part.trim()).filter(Boolean).map((part) => {
    const index = part.indexOf('=');
    return index > 0 ? [part.slice(0, index).trim(), part.slice(index + 1).trim()] : [part, ''];
  }).filter(([key]) => key));
}
