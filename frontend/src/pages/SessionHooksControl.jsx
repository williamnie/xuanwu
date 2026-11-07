import { useEffect, useState } from 'react';
import { request } from '../api/base.js';
import './SessionHooksControl.css';

function buttonLabel(online, busy, error, status) {
  if (!online) return '节点离线';
  if (busy) return '正在安装…';
  if (error) return '重新检查';
  if (!status) return '正在检查…';
  if (status.installed) return '已安装 hooks';
  return status.repair ? '修复 hooks' : '安装 hooks';
}

export default function SessionHooksControl({ nodeId, name = '主节点', online = true }) {
  const path = nodeId ? `/api/nodes/${encodeURIComponent(nodeId)}/session-hooks` : '/api/system/session-hooks';
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!online) return undefined;
    let current = true;
    request(path).then(result => { if (current) setStatus(result); })
      .catch(err => { if (current) setError(err.message); });
    return () => { current = false; };
  }, [path, online, attempt]);

  const install = async () => {
    setBusy(true);
    setError('');
    try { setStatus(await request(path, { method: 'POST' })); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };
  const retry = () => { setError(''); setStatus(null); setAttempt(value => value + 1); };
  const installed = online && status?.installed;
  const label = buttonLabel(online, busy, error, status);
  return (
    <div className="session-hooks-control">
      <button type="button" className="btn btn-secondary" aria-label={`${name}：${label}`}
        disabled={!online || busy || (!status && !error) || (installed && !error)} onClick={error ? retry : install}>{label}</button>
      {online && error && <span className="settings-inline-error" role="alert">{error}</span>}
      {installed && !error && <span role="status">请重开{status.agents.includes('codex') ? '会话，并在 Codex 中信任新 hook' : ' Claude Code 会话'}。</span>}
    </div>
  );
}
