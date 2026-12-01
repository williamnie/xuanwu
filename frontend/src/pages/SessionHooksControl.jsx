import { useEffect, useState } from 'react';
import { request } from '../api/base.js';
import './SessionHooksControl.css';
import { tx } from '../i18n/tx.js';

function buttonLabel(online, busy, error, status) {
  if (!online) return tx('s.SessionHooksControl.1');
  if (busy) return tx('s.SessionHooksControl.2');
  if (error) return tx('s.SessionHooksControl.3');
  if (!status) return tx('s.SessionHooksControl.4');
  if (status.installed) return tx('s.SessionHooksControl.5');
  return status.repair ? tx('s.SessionHooksControl.6') : tx('s.SessionHooksControl.7');
}

export default function SessionHooksControl({ nodeId, name = tx('s.SessionHooksControl.8'), online = true }) {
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
      <button type="button" className="btn btn-secondary" aria-label={tx('s.SessionHooksControl.9', { name, label })}
        disabled={!online || busy || (!status && !error) || (installed && !error)} onClick={error ? retry : install}>{label}</button>
      {online && error && <span className="settings-inline-error" role="alert">{error}</span>}
      {installed && !error && <span role="status">{tx('s.SessionHooksControl.10')}{status.agents.includes('codex') ? tx('s.SessionHooksControl.11') : tx('s.SessionHooksControl.12')}{tx('s.SessionHooksControl.13')}</span>}
    </div>
  );
}
