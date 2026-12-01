import { connectorsApi } from '../api/connectors.js';
import { useEffect, useMemo, useState } from 'react';
import { PlugZap, RefreshCw, ShieldCheck } from 'lucide-react';
import { message } from '../store/toastStore';
import { mcpServerLifecycleStates } from '../utils/mcpLifecycle.js';
import { RemoteSignIn, SecretsForm } from './PiMcpServerAccess.jsx';
import { disconnectSignIn, finishSignIn, saveServerSecrets, startSignIn } from './piMcpServerAccessActions.js';
import { ManualServerForm } from './PiMcpManualServerForm.jsx';
import './PiMcpManagementPanel.css';
import { tx } from '../i18n/tx.js';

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
      {installed.length > 0 && <ServerGroup title={tx('s.PiMcpManagementPanel.1')} servers={installed} state={state} showForget />}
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
        <p className="pi-mcp-panel__description">{tx('s.PiMcpManagementPanel.2')} {redactedText}{tx('s.PiMcpManagementPanel.3')}</p>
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
      <strong><ShieldCheck size={15} /> {tx('s.PiMcpManagementPanel.4')}</strong>
      <div className={`pi-mcp-panel__notice-copy${error ? ' is-error' : ''}`}>
        {error || tx('s.PiMcpManagementPanel.5')}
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
      <span className="pi-mcp-panel__muted">{visible ? tx('s.PiMcpManagementPanel.6', { visible }) : tx('s.PiMcpManagementPanel.7')}</span>
    </div>
  );
}

function ServerGroup({ servers, showForget = false, state, title }) {
  return (
    <div className="pi-mcp-panel__section">
      <h3 className="pi-mcp-panel__section-title">{title}</h3>
      {servers.length === 0 ? <div className="pi-mcp-panel__muted">{tx('s.PiMcpManagementPanel.8')}</div> : servers.map((server) => <ServerCard key={server.id} server={server} showForget={showForget} state={state} />)}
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
        {server.metadata?.source_url && <div className="pi-mcp-panel__muted">{tx('s.PiMcpManagementPanel.9')} {server.metadata.source_url}</div>}
        <Diagnostics diagnostics={server.diagnostics} />
        <SecretsForm onSave={state.saveSecrets} server={server} />
        <RemoteSignIn server={server} state={state} />
      </div>
      <div className="pi-mcp-panel__actions">
        <label className="pi-mcp-panel__approval-field">
          <span className="ds-mono-label">{tx('s.PiMcpManagementPanel.10')}</span>
          <select aria-label={tx('s.PiMcpManagementPanel.11', { value: server.name || server.id })} className="form-control" onChange={(event) => state.setApprovalMode(server, event.target.value)} value={server.approval_mode || 'dangerous_only'}>
            <option value="dangerous_only">{tx('s.PiMcpManagementPanel.12')}</option>
            <option value="every_write">{tx('s.PiMcpManagementPanel.13')}</option>
            <option value="read_only">{tx('s.PiMcpManagementPanel.14')}</option>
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
        <div className="pi-mcp-panel__muted">{capability.kind} · {capability.permission} · risk {capability.risk_level} · {capability.requires_confirmation ? tx('s.PiMcpManagementPanel.15') : tx('s.PiMcpManagementPanel.16')} · {capability.enabled ? 'enabled' : 'disabled'}</div>
      </div>
      <button className="btn btn-secondary" onClick={() => onToggle(capability)} type="button">{capability.enabled ? 'Disable' : 'Enable this capability'}</button>
    </div>
  );
}

function ApprovalGrants({ grants, onRevoke }) {
  if (!grants.length) return null;
  return <div className="pi-mcp-panel__capability-group">
    <h3 className="pi-mcp-panel__section-title">{tx('s.PiMcpManagementPanel.17')}</h3>
    <div className="pi-mcp-panel__muted">{tx('s.PiMcpManagementPanel.18')}</div>
    {grants.map((grant) => <div className="pi-mcp-panel__row-card" key={grant.id}>
      <div><strong>{grant.capability_id}</strong><div className="pi-mcp-panel__muted">{grant.project_id ? tx('s.PiMcpManagementPanel.19', { project_id: grant.project_id }) : tx('s.PiMcpManagementPanel.20')} · {grant.granted_by}</div></div>
      <button className="btn btn-secondary" onClick={() => onRevoke(grant)} type="button">{tx('s.PiMcpManagementPanel.21')}</button>
    </div>)}
  </div>;
}

function approvalModeDescription(mode) {
  if (mode === 'every_write') return tx('s.PiMcpManagementPanel.22');
  if (mode === 'read_only') return tx('s.PiMcpManagementPanel.23');
  return tx('s.PiMcpManagementPanel.24');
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
  } catch (err) { setters.setError(err.message || tx('s.PiMcpManagementPanel.25')); }
  finally { setters.setLoading(false); }
}

async function revokeApprovalGrant(id, { loadAll, setError }) {
  try { await connectorsApi.revokePiMcpApprovalGrant(id); message.success(tx('s.PiMcpManagementPanel.26')); await loadAll(); }
  catch (err) { setError(err.message || tx('s.PiMcpManagementPanel.27')); }
}

async function scanMcp({ loadAll, setError, setScanning }) {
  setScanning(true);
  try { await connectorsApi.scanPiMcpDiscovery({}); message.success(tx('s.PiMcpManagementPanel.28')); await loadAll(); }
  catch (err) { setError(err.message || tx('s.PiMcpManagementPanel.29')); }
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
    state.setForm(emptyForm); message.success(tx('s.PiMcpManagementPanel.30')); await state.loadAll();
  } catch (err) { state.setError(err.message || tx('s.PiMcpManagementPanel.31')); }
  finally { state.setSaving(false); }
}

async function patchServer(id, patch, { loadAll, setError }) {
  try { await connectorsApi.patchPiMcpServer(id, patch); await loadAll(); }
  catch (err) { setError(err.message || tx('s.PiMcpManagementPanel.32')); }
}

async function introspectServerCapabilities(id, { loadAll, setError }) {
  try { await connectorsApi.introspectPiMcpServer(id); await loadAll(); }
  catch (err) { setError(err.message || tx('s.PiMcpManagementPanel.33')); }
}

async function patchCapability(id, patch, { loadAll, setError }) {
  try { await connectorsApi.patchPiMcpCapability(id, patch); await loadAll(); }
  catch (err) { setError(err.message || tx('s.PiMcpManagementPanel.34')); }
}

async function forgetDisabledServer(server, { loadAll, setError }) {
  if (server.enabled) return;
  try { await connectorsApi.deletePiMcpServer(server.id); await loadAll(); }
  catch (err) { setError(err.message || tx('s.PiMcpManagementPanel.35')); }
}

function groupCapabilities(items) {
  return {
    [tx('s.PiMcpManagementPanel.groupReadOnly')]: items.filter((item) => item.read_only),
    [tx('s.PiMcpManagementPanel.groupWrite')]: items.filter((item) => !item.read_only && item.risk_level !== 'high'),
    [tx('s.PiMcpManagementPanel.groupHighRisk')]: items.filter((item) => !item.read_only && item.risk_level === 'high'),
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
