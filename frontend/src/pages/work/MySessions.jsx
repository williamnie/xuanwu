import { useCallback, useEffect, useRef, useState } from 'react';
import { Plus, RefreshCw, TerminalSquare } from 'lucide-react';
import { agentSessionsApi } from '../../api/agentSessions.js';
import { eventsApi } from '../../api/events.js';
import TaskSubviewTabs from './TaskSubviewTabs.jsx';
import { mySessionRows } from './mySessionsModel.js';
import '../command-center/HomeProgress.css';
import '../command-center/TodoSection.css';
import './MySessions.css';
import { tx } from '../../i18n/tx.js';

const REFRESH_MS = 30_000;

// 任务页「我的会话」：你自己在电脑上开的 Codex / Claude 会话（和手机的会话列表同一份），
// 以及在玄武里新开编程会话的入口。玄武派的活在「任务」里看，这里不混进来（2026-12-07）。
export default function MySessions({ navigateTo, onNewSession }) {
  const [rows, setRows] = useState([]);
  const [state, setState] = useState('loading');
  const loading = useRef(false);

  const load = useCallback(async () => {
    if (loading.current) return;
    loading.current = true;
    try {
      setRows(mySessionRows(await agentSessionsApi.recent()));
      setState('ready');
    } catch {
      setState(current => current === 'ready' ? 'ready' : 'error');
    } finally {
      loading.current = false;
    }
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

  return (
    <section className="my-sessions-page bg-grid-tech">
      <TaskSubviewTabs active="sessions" navigateTo={navigateTo} />
      <header className="my-sessions-header">
        <div>
          <h1>{tx('s.work.MySessions.1')}</h1>
          <p>{tx('s.work.MySessions.2')}</p>
        </div>
        <div className="my-sessions-actions">
          <button aria-label={tx('s.work.MySessions.3')} className="work-action-secondary work-action-icon" onClick={load} title={tx('s.work.MySessions.3')} type="button">
            <RefreshCw size={14} />
          </button>
          {onNewSession ? (
            <button className="work-action-secondary" onClick={onNewSession} type="button"><Plus size={14} /> {tx('s.work.MySessions.4')}</button>
          ) : null}
        </div>
      </header>

      <div className="my-sessions-scroll">
        <section aria-label={tx('s.work.MySessions.5')} className="home-progress todo-section">
          <header className="home-progress-head"><span className="ds-mono-label">{tx('s.work.MySessions.5')}</span></header>
          {state === 'loading' && rows.length === 0 ? <p className="home-progress-empty">{tx('s.work.MySessions.6')}</p> : null}
          {state === 'error' && rows.length === 0 ? <p className="home-progress-empty">{tx('s.work.MySessions.7')}</p> : null}
          {state === 'ready' && rows.length === 0 ? (
            <div className="my-sessions-empty">
              <TerminalSquare aria-hidden="true" size={34} />
              <span>{tx('s.work.MySessions.8')}</span>
            </div>
          ) : null}
          {rows.map(row => (
            <div className="home-progress-row todo-row" key={row.id}>
              <span className={`status-dot ${row.tone}`} aria-hidden="true" />
              <span className="home-progress-title">{row.title}</span>
              <span className="home-progress-meta">{row.meta}</span>
              <span className="todo-row-actions">
                <button className="home-progress-link" onClick={() => navigateTo('runs', null, '', '', { externalSessionId: row.id })} type="button">{tx('s.work.MySessions.9')}</button>
              </span>
              {row.note ? <span className="todo-row-note">{row.note}</span> : null}
            </div>
          ))}
        </section>
      </div>
    </section>
  );
}
