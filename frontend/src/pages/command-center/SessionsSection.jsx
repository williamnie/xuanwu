import { useCallback, useEffect, useRef, useState } from 'react';
import { agentSessionsApi } from '../../api/agentSessions.js';
import { eventsApi } from '../../api/events.js';
import { message as toast } from '../../store/toastStore.js';
import { sessionRows } from './sessionListModel.js';
import './HomeProgress.css';
import './TodoSection.css';
import { tx } from '../../i18n/tx.js';

const REFRESH_MS = 30_000;

// 你的会话：你自己在电脑上开的会话，玄武只是替你看着，不用你拍板，所以不进「要你拍板」、不计数（2026-12-02）。
// 没有就整节不显示；读失败也不打扰，下次定时重读。
export default function SessionsSection({ navigateTo }) {
  const [rows, setRows] = useState([]);
  const [busyId, setBusyId] = useState('');
  const loading = useRef(false);

  const load = useCallback(async () => {
    if (loading.current) return;
    loading.current = true;
    try { setRows(sessionRows(await agentSessionsApi.list())); }
    catch { /* 次要信息：保留上次的内容 */ }
    finally { loading.current = false; }
  }, []);

  useEffect(() => {
    load();
    let timer = 0;
    const unsubscribe = eventsApi.subscribeToEvents(event => {
      if (timer || event?.type !== 'agent_session.changed') return;
      timer = window.setTimeout(() => { timer = 0; load(); }, 500);
    });
    const interval = window.setInterval(load, REFRESH_MS);
    return () => { window.clearTimeout(timer); window.clearInterval(interval); unsubscribe(); };
  }, [load]);

  const dismiss = async row => {
    if (busyId) return;
    setBusyId(row.id);
    try { await agentSessionsApi.seen(row.id, row.updatedAt); }
    catch (error) { toast.error(error?.message || tx('s.command-center.SessionsSection.1')); }
    finally { await load(); setBusyId(''); }
  };

  return <SessionList busyId={busyId} onDismiss={dismiss} onOpen={row => navigateTo('runs', null, '', '', { externalSessionId: row.id })} rows={rows} />;
}

export function SessionList({ busyId = '', onDismiss, onOpen, rows }) {
  if (rows.length === 0) return null;
  return <section className="home-progress todo-section" aria-label={tx('s.command-center.SessionsSection.5')}>
    <header className="home-progress-head"><span className="ds-mono-label">{tx('s.command-center.SessionsSection.5')}</span></header>
    {rows.map(row => (
      <div className="home-progress-row todo-row" key={row.key}>
        <span className={`status-dot ${row.tone}`} aria-hidden="true" />
        <span className="home-progress-title">{row.title}</span>
        <span className="home-progress-meta">{row.meta}</span>
        <span className="todo-row-actions">
          <button className="home-progress-link" onClick={() => onOpen(row)} type="button">{tx('s.command-center.SessionsSection.2')}</button>
          {row.dismissible ? <button className="home-progress-link" disabled={Boolean(busyId)} onClick={() => onDismiss(row)} type="button">
            {busyId === row.id ? tx('s.command-center.SessionsSection.3') : tx('s.command-center.SessionsSection.4')}
          </button> : null}
        </span>
        {row.note ? <span className="todo-row-note">{row.note}</span> : null}
      </div>
    ))}
  </section>;
}
