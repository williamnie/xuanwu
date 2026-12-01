import { useCallback, useEffect, useState } from 'react';
import { Check, Copy, Plus, RefreshCw, Server, ShieldCheck, Trash2, TriangleAlert } from 'lucide-react';
import { nodesApi } from '../api/nodes.js';
import { useDataStore } from '../store/dataStore.js';
import { message } from '../store/toastStore.js';
import { isPrivateHubHost, nodeProviderSummary, nodeStartCommand, nodeStatus } from './remoteNodesModel.js';
import SessionHooksControl from './SessionHooksControl.jsx';
import './RemoteNodesPanel.css';
import { tx } from '../i18n/tx.js';

// 远程节点：装了 Agent 端的其他机器主动连回中心，中心即可调度它们上面的项目与编程工具。
export default function RemoteNodesPanel() {
  const [nodes, setNodes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState(null);
  const [revokingId, setRevokingId] = useState('');
  const [confirmRevokeId, setConfirmRevokeId] = useState('');
  const [editing, setEditing] = useState(null);
  const [confirmRotateId, setConfirmRotateId] = useState('');
  const [saving, setSaving] = useState(false);
  const actionsDisabled = loading || creating || saving || Boolean(revokingId) || adding || Boolean(created);
  const hubUrl = window.location.origin;
  const publicHub = !isPrivateHubHost(window.location.hostname);

  const load = useCallback(async (fresh = false) => {
    setLoading(true);
    try {
      const result = await nodesApi.listNodes({ fresh });
      setNodes(Array.isArray(result?.nodes) ? result.nodes : []);
      setError('');
    } catch (err) {
      setError(err.message || tx('s.RemoteNodesPanel.1'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const create = async (event) => {
    event.preventDefault();
    if (!name.trim()) return;
    setCreating(true);
    try {
      const result = await nodesApi.createNode(name.trim());
      setCreated({ name: result.node.name, token: result.token });
      setAdding(false);
      setName('');
      await load();
    } catch (err) {
      message.error(err.message || tx('s.RemoteNodesPanel.2'));
    } finally {
      setCreating(false);
    }
  };

  const revoke = async (node) => {
    setRevokingId(node.id);
    try {
      await nodesApi.revokeNode(node.id);
      message.success(tx('s.RemoteNodesPanel.3', { name: node.name }));
      setConfirmRevokeId('');
      await load();
    } catch (err) {
      message.error(err.message || tx('s.RemoteNodesPanel.4'));
    } finally {
      setRevokingId('');
    }
  };

  const updateNode = (node) => {
    setNodes(current => current.map(item => item.id === node.id ? node : item));
    useDataStore.getState().updateNode(node);
  };

  const rename = async (event) => {
    event.preventDefault();
    if (saving || !editing.name.trim()) return;
    setSaving(true);
    try {
      const result = await nodesApi.renameNode(editing.id, editing.name.trim());
      updateNode(result.node);
      setEditing(null);
      message.success(tx('s.RemoteNodesPanel.5'));
    } catch (err) {
      message.error(err.message || tx('s.RemoteNodesPanel.6'));
    } finally {
      setSaving(false);
    }
  };

  const rotate = async (node) => {
    if (saving) return;
    setSaving(true);
    try {
      const result = await nodesApi.rotateNodeToken(node.id);
      updateNode(result.node);
      setCreated({ name: result.node.name, token: result.token, rotated: true });
      setConfirmRotateId('');
    } catch (err) {
      message.error(err.message || tx('s.RemoteNodesPanel.7'));
    } finally {
      setSaving(false);
    }
  };

  const copyCommand = async () => {
    try {
      await copyText(nodeStartCommand({ hubUrl, token: created.token }));
      message.success(tx('s.RemoteNodesPanel.8'));
    } catch (err) {
      message.error(err.message || tx('s.RemoteNodesPanel.9'));
    }
  };

  return (
    <section className="glass-card remote-nodes-panel" aria-labelledby="remote-nodes-title">
      <div className="remote-nodes-header">
        <div>
          <div className="settings-entry-eyebrow">Execution nodes</div>
          <h2 id="remote-nodes-title"><Server size={16} /> {tx('s.RemoteNodesPanel.10')}</h2>
          <p>{tx('s.RemoteNodesPanel.11')}</p>
        </div>
        <div className="remote-nodes-actions">
          <button className="btn btn-secondary" disabled={loading || saving || Boolean(revokingId) || Boolean(editing) || Boolean(confirmRotateId) || Boolean(confirmRevokeId)} onClick={() => load(true)} type="button" aria-label={tx('s.RemoteNodesPanel.12')}>
            <RefreshCw className={loading ? 'spin-animation' : ''} size={14} />{tx('s.RemoteNodesPanel.13')}</button>
          <button className="btn btn-secondary" disabled={actionsDisabled || Boolean(editing) || Boolean(confirmRotateId) || Boolean(confirmRevokeId)} onClick={() => setAdding(true)} type="button">
            <Plus size={14} />{tx('s.RemoteNodesPanel.14')}</button>
        </div>
      </div>

      <div className="remote-node-main">
        <strong>{tx('s.RemoteNodesPanel.15')}</strong>
        <p className="remote-nodes-empty">{tx('s.RemoteNodesPanel.16')}</p>
        <SessionHooksControl />
      </div>

      {error && <div className="settings-inline-error" role="alert">{error}</div>}

      {adding && (
        <form className="remote-nodes-form" onSubmit={create}>
          <label className="form-group">
            <span className="ds-mono-label">{tx('s.RemoteNodesPanel.17')}</span>
            <input autoFocus className="form-control" maxLength={64} onChange={event => setName(event.target.value)} placeholder={tx('s.RemoteNodesPanel.18')} value={name} />
          </label>
          {publicHub && (
            <div className="remote-nodes-warning" role="status">
              <TriangleAlert size={14} />
              <span>{tx('s.RemoteNodesPanel.19')} {window.location.hostname} {tx('s.RemoteNodesPanel.20')}</span>
            </div>
          )}
          <div className="remote-nodes-form-actions">
            <button className="btn btn-secondary" disabled={creating} onClick={() => { setAdding(false); setName(''); }} type="button">{tx('s.RemoteNodesPanel.21')}</button>
            <button className="btn btn-secondary" disabled={creating || !name.trim()} type="submit">{creating ? tx('s.RemoteNodesPanel.22') : tx('s.RemoteNodesPanel.23')}</button>
          </div>
        </form>
      )}

      {created && (
        <div className="remote-nodes-reveal" role="status">
          <div className="remote-nodes-reveal-heading">
            <div><ShieldCheck size={14} /><strong>{created.name} {tx('s.RemoteNodesPanel.24')}</strong></div>
            <button className="btn btn-secondary" onClick={copyCommand} type="button"><Copy size={14} />{tx('s.RemoteNodesPanel.25')}</button>
          </div>
          {created.rotated && <p>{tx('s.RemoteNodesPanel.26')}</p>}
          <p>{tx('s.RemoteNodesPanel.27')} <code>{tx('s.RemoteNodesPanel.28')}</code> {tx('s.RemoteNodesPanel.29')} <code>xuanwu node</code> {tx('s.RemoteNodesPanel.30')} <code>xuanwu node install --start</code>{tx('s.RemoteNodesPanel.31')}</p>
          <code className="remote-nodes-command">{nodeStartCommand({ hubUrl, token: created.token })}</code>
          <button className="btn btn-secondary" onClick={() => setCreated(null)} type="button"><Check size={14} />{tx('s.RemoteNodesPanel.32')}</button>
        </div>
      )}

      {!loading && nodes.length === 0 && !adding && !created ? (
        <p className="remote-nodes-empty">{tx('s.RemoteNodesPanel.33')}</p>
      ) : (
        <ul className="remote-nodes-list">
          {nodes.map(node => {
            const status = nodeStatus(node);
            const confirming = confirmRevokeId === node.id;
            return (
              <li className="remote-node-row" key={node.id}>
                <div className="remote-node-main">
                  <div className="remote-node-title">
                    <span className={`status-dot ${status.dot}`} aria-hidden="true" />
                    <strong>{node.name}</strong>
                    <span className={`remote-node-state is-${status.tone}`}>{status.label}</span>
                  </div>
                  {editing?.id === node.id && (
                    <form className="remote-nodes-form" onSubmit={rename}>
                      <label className="form-group">
                        <span className="ds-mono-label">{tx('s.RemoteNodesPanel.17')}</span>
                        <input autoFocus className="form-control" maxLength={64} disabled={saving} value={editing.name} onChange={event => setEditing({ id: node.id, name: event.target.value })} />
                      </label>
                      <div className="remote-nodes-form-actions">
                        <button className="btn btn-secondary" disabled={saving} onClick={() => setEditing(null)} type="button">{tx('s.RemoteNodesPanel.21')}</button>
                        <button className="btn btn-secondary" disabled={saving || !editing.name.trim()} type="submit">{saving ? tx('s.RemoteNodesPanel.34') : tx('s.RemoteNodesPanel.35')}</button>
                      </div>
                    </form>
                  )}
                  <div className="remote-node-meta">
                    <span><span className="ds-mono-label">Host</span>{node.info?.hostname || '—'}</span>
                    <span><span className="ds-mono-label">Address</span>{node.last_remote_addr || '—'}</span>
                    <span><span className="ds-mono-label">Tools</span>{nodeProviderSummary(node)}</span>
                    <span><span className="ds-mono-label">Slots</span>{node.info?.max_parallel || 1}</span>
                  </div>
                  <SessionHooksControl key={`${node.id}-${node.online}`} nodeId={node.id} name={node.name} online={node.online} />
                  {node.version_mismatch && (
                    <p className="remote-nodes-warning-text">{tx('s.RemoteNodesPanel.36')} {node.info?.version} {tx('s.RemoteNodesPanel.37')} {node.hub_version} {tx('s.RemoteNodesPanel.38')}</p>
                  )}
                  {node.private_network === false && (
                    <p className="remote-nodes-warning-text">{tx('s.RemoteNodesPanel.39')}</p>
                  )}
                </div>
                {confirmRotateId === node.id ? (
                  <div className="remote-node-confirm">
                    <span>{tx('s.RemoteNodesPanel.40')}</span>
                    <button className="btn btn-secondary" disabled={saving} onClick={() => setConfirmRotateId('')} type="button">{tx('s.RemoteNodesPanel.21')}</button>
                    <button className="btn btn-secondary btn-danger" disabled={saving || loading} onClick={() => rotate(node)} type="button">{saving ? tx('s.RemoteNodesPanel.41') : tx('s.RemoteNodesPanel.42')}</button>
                  </div>
                ) : confirming ? (
                  <div className="remote-node-confirm">
                    <span>{tx('s.RemoteNodesPanel.43')}</span>
                    <button className="btn btn-secondary" disabled={revokingId === node.id} onClick={() => setConfirmRevokeId('')} type="button">{tx('s.RemoteNodesPanel.21')}</button>
                    <button className="btn btn-secondary btn-danger" disabled={revokingId === node.id} onClick={() => revoke(node)} type="button">
                      {revokingId === node.id ? tx('s.RemoteNodesPanel.44') : tx('s.RemoteNodesPanel.45')}
                    </button>
                  </div>
                ) : (
                  <div className="remote-nodes-actions">
                    <button className="btn btn-secondary" disabled={actionsDisabled} aria-label={tx('s.RemoteNodesPanel.46', { name: node.name })} onClick={() => { setEditing({ id: node.id, name: node.name }); setConfirmRotateId(''); setConfirmRevokeId(''); }} type="button">{tx('s.RemoteNodesPanel.47')}</button>
                    <button className="btn btn-secondary" disabled={actionsDisabled} aria-label={tx('s.RemoteNodesPanel.48', { name: node.name })} onClick={() => { setConfirmRotateId(node.id); setConfirmRevokeId(''); setEditing(null); }} type="button">{tx('s.RemoteNodesPanel.49')}</button>
                    <button
                      aria-label={tx('s.RemoteNodesPanel.50', { name: node.name })}
                      className="btn btn-secondary btn-danger project-card-icon-btn"
                      disabled={actionsDisabled}
                      onClick={() => { setConfirmRevokeId(node.id); setConfirmRotateId(''); setEditing(null); }}
                      title={tx('s.RemoteNodesPanel.51')}
                      type="button"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function copyText(text) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  const textarea = document.createElement('textarea');
  textarea.value = text;
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand('copy');
  document.body.removeChild(textarea);
  return Promise.resolve();
}
