import { useCallback, useEffect, useState } from 'react';
import { Check, Copy, Plus, RefreshCw, Server, ShieldCheck, Trash2, TriangleAlert } from 'lucide-react';
import { nodesApi } from '../api/nodes.js';
import { useDataStore } from '../store/dataStore.js';
import { message } from '../store/toastStore.js';
import { isPrivateHubHost, nodeProviderSummary, nodeStartCommand, nodeStatus } from './remoteNodesModel.js';
import SessionHooksControl from './SessionHooksControl.jsx';
import './RemoteNodesPanel.css';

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
      setError(err.message || '读取远程节点失败');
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
      message.error(err.message || '添加节点失败');
    } finally {
      setCreating(false);
    }
  };

  const revoke = async (node) => {
    setRevokingId(node.id);
    try {
      await nodesApi.revokeNode(node.id);
      message.success(`节点 ${node.name} 已移除，它将立即断开`);
      setConfirmRevokeId('');
      await load();
    } catch (err) {
      message.error(err.message || '移除节点失败');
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
      message.success('节点名称已更新');
    } catch (err) {
      message.error(err.message || '改名失败');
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
      message.error(err.message || '轮换密钥失败');
    } finally {
      setSaving(false);
    }
  };

  const copyCommand = async () => {
    try {
      await copyText(nodeStartCommand({ hubUrl, token: created.token }));
      message.success('启动命令已复制');
    } catch (err) {
      message.error(err.message || '复制失败');
    }
  };

  return (
    <section className="glass-card remote-nodes-panel" aria-labelledby="remote-nodes-title">
      <div className="remote-nodes-header">
        <div>
          <div className="settings-entry-eyebrow">Execution nodes</div>
          <h2 id="remote-nodes-title"><Server size={16} /> 执行节点</h2>
          <p>在其他机器上运行 Agent 端，玄武就能调度那台机器上的项目和编程工具。建议通过 Tailscale 等内网组网连接。</p>
        </div>
        <div className="remote-nodes-actions">
          <button className="btn btn-secondary" disabled={loading || saving || Boolean(revokingId) || Boolean(editing) || Boolean(confirmRotateId) || Boolean(confirmRevokeId)} onClick={() => load(true)} type="button" aria-label="刷新节点列表">
            <RefreshCw className={loading ? 'spin-animation' : ''} size={14} />刷新
          </button>
          <button className="btn btn-secondary" disabled={actionsDisabled || Boolean(editing) || Boolean(confirmRotateId) || Boolean(confirmRevokeId)} onClick={() => setAdding(true)} type="button">
            <Plus size={14} />添加节点
          </button>
        </div>
      </div>

      <div className="remote-node-main">
        <strong>主节点 · 会话提醒</strong>
        <p className="remote-nodes-empty">在运行会话的机器上安装 hooks。Codex 和 Claude Code 会把你的提问和最终回复发到玄武，方便你在配对的手机上查看。</p>
        <SessionHooksControl />
      </div>

      {error && <div className="settings-inline-error" role="alert">{error}</div>}

      {adding && (
        <form className="remote-nodes-form" onSubmit={create}>
          <label className="form-group">
            <span className="ds-mono-label">节点名称</span>
            <input autoFocus className="form-control" maxLength={64} onChange={event => setName(event.target.value)} placeholder="例如：工作室 MacBook" value={name} />
          </label>
          {publicHub && (
            <div className="remote-nodes-warning" role="status">
              <TriangleAlert size={14} />
              <span>当前中心地址 {window.location.hostname} 不是内网地址。测试版未针对公网加固，建议改用 Tailscale 等内网地址访问后再添加节点。</span>
            </div>
          )}
          <div className="remote-nodes-form-actions">
            <button className="btn btn-secondary" disabled={creating} onClick={() => { setAdding(false); setName(''); }} type="button">取消</button>
            <button className="btn btn-secondary" disabled={creating || !name.trim()} type="submit">{creating ? '正在添加…' : '生成密钥'}</button>
          </div>
        </form>
      )}

      {created && (
        <div className="remote-nodes-reveal" role="status">
          <div className="remote-nodes-reveal-heading">
            <div><ShieldCheck size={14} /><strong>{created.name} 的密钥只显示这一次</strong></div>
            <button className="btn btn-secondary" onClick={copyCommand} type="button"><Copy size={14} />复制命令</button>
          </div>
          {created.rotated && <p>旧密钥已失效，旧连接已断开。请使用新密钥重新连接，并沿用节点原有的项目目录和启动参数。已安装服务的节点需更新服务配置并重启。</p>}
          <p>在节点机器上执行下面的命令，把 <code>&lt;项目所在目录&gt;</code> 换成允许玄武工作的目录（可重复 --root）。节点连上后会出现在下方列表。长期运行时把 <code>xuanwu node</code> 换成 <code>xuanwu node install --start</code>，会注册为开机自启的服务。</p>
          <code className="remote-nodes-command">{nodeStartCommand({ hubUrl, token: created.token })}</code>
          <button className="btn btn-secondary" onClick={() => setCreated(null)} type="button"><Check size={14} />我已保存</button>
        </div>
      )}

      {!loading && nodes.length === 0 && !adding && !created ? (
        <p className="remote-nodes-empty">还没有远程节点。添加后，可在添加项目时选择项目所在的节点。</p>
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
                        <span className="ds-mono-label">节点名称</span>
                        <input autoFocus className="form-control" maxLength={64} disabled={saving} value={editing.name} onChange={event => setEditing({ id: node.id, name: event.target.value })} />
                      </label>
                      <div className="remote-nodes-form-actions">
                        <button className="btn btn-secondary" disabled={saving} onClick={() => setEditing(null)} type="button">取消</button>
                        <button className="btn btn-secondary" disabled={saving || !editing.name.trim()} type="submit">{saving ? '正在保存…' : '保存名称'}</button>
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
                    <p className="remote-nodes-warning-text">节点版本 {node.info?.version} 与中心 {node.hub_version} 不一致，请在节点上升级 xuanwu 后重启节点服务。</p>
                  )}
                  {node.private_network === false && (
                    <p className="remote-nodes-warning-text">该节点通过非内网地址连接，测试版未针对公网加固，建议改用 Tailscale 等内网组网。</p>
                  )}
                </div>
                {confirmRotateId === node.id ? (
                  <div className="remote-node-confirm">
                    <span>轮换后旧密钥立即失效，节点会断开，重新连接前执行与状态回传将受影响。项目关联保留，请保存新密钥。</span>
                    <button className="btn btn-secondary" disabled={saving} onClick={() => setConfirmRotateId('')} type="button">取消</button>
                    <button className="btn btn-secondary btn-danger" disabled={saving || loading} onClick={() => rotate(node)} type="button">{saving ? '正在轮换…' : '确认轮换'}</button>
                  </div>
                ) : confirming ? (
                  <div className="remote-node-confirm">
                    <span>移除后节点立即断开，它上面的项目将无法执行。</span>
                    <button className="btn btn-secondary" disabled={revokingId === node.id} onClick={() => setConfirmRevokeId('')} type="button">取消</button>
                    <button className="btn btn-secondary btn-danger" disabled={revokingId === node.id} onClick={() => revoke(node)} type="button">
                      {revokingId === node.id ? '正在移除…' : '确认移除'}
                    </button>
                  </div>
                ) : (
                  <div className="remote-nodes-actions">
                    <button className="btn btn-secondary" disabled={actionsDisabled} aria-label={`改名节点 ${node.name}`} onClick={() => { setEditing({ id: node.id, name: node.name }); setConfirmRotateId(''); setConfirmRevokeId(''); }} type="button">改名</button>
                    <button className="btn btn-secondary" disabled={actionsDisabled} aria-label={`轮换密钥 ${node.name}`} onClick={() => { setConfirmRotateId(node.id); setConfirmRevokeId(''); setEditing(null); }} type="button">轮换密钥</button>
                    <button
                      aria-label={`移除节点 ${node.name}`}
                      className="btn btn-secondary btn-danger project-card-icon-btn"
                      disabled={actionsDisabled}
                      onClick={() => { setConfirmRevokeId(node.id); setConfirmRotateId(''); setEditing(null); }}
                      title="移除"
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
