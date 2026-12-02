import { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarClock, ChevronDown, ChevronRight, ListPlus } from 'lucide-react';
import { inboxItemsApi } from '../../api/inboxItems.js';
import { eventsApi, isStreamingEvent } from '../../api/events.js';
import { message as toast } from '../../store/toastStore.js';
import { isInboxRefreshEvent } from './inboxController.js';
import { todoRows } from './todoListModel.js';
import './HomeProgress.css';
import './TodoSection.css';
import { tx } from '../../i18n/tx.js';

const CLOSED_PREVIEW = 5;
const REFRESH_MS = 30_000;

// 待办：你自己要做的事，网页上只在这里，不在「要你拍板」出卡（2026-12-02）。列出全部开着的，加上最近关掉的
// （你点的、你回复后玄武关的），关错了可以重新打开。想交给玄武做时，从「更多」创建 Issue / 定时任务。
export default function TodoSection({ onCreateIssue, onCreateCron }) {
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(0);
  const [moreId, setMoreId] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const [closedOpen, setClosedOpen] = useState(false);
  const loading = useRef(false);

  const load = useCallback(async () => {
    if (loading.current) return;
    loading.current = true;
    try { setList(await inboxItemsApi.listTodos(14)); setError(''); }
    catch (loadError) { setError(loadError?.message || tx('s.command-center.TodoSection.1')); }
    finally { loading.current = false; }
  }, []);

  useEffect(() => {
    load();
    let timer = 0;
    const unsubscribe = eventsApi.subscribeToEvents(event => {
      if (timer || isStreamingEvent(event) || !isInboxRefreshEvent(event)) return;
      timer = window.setTimeout(() => { timer = 0; load(); }, 500);
    });
    // 漏了事件、读失败、到期时间过了，都靠定时重读跟上。
    const interval = window.setInterval(load, REFRESH_MS);
    return () => { window.clearTimeout(timer); window.clearInterval(interval); unsubscribe(); };
  }, [load]);

  const act = async (row, call, done, failed) => {
    if (busyId) return;
    setBusyId(row.id);
    try {
      await call(row.id);
      toast.success(done);
      await load();
    } catch (actError) {
      toast.error(tx('s.command-center.TodoSection.3', { failed, value: actError?.message || tx('s.command-center.TodoSection.2') }));
      await load();
    } finally { setBusyId(0); }
  };
  const reopen = row => act(row, inboxItemsApi.reopenTodo, tx('s.command-center.TodoSection.4'), tx('s.command-center.TodoSection.5'));
  const complete = row => act(row, inboxItemsApi.completeTodo, tx('s.command-center.TodoSection.6', { title: row.title }), tx('s.command-center.TodoSection.7'));
  const dismiss = row => act(row, inboxItemsApi.dismissTodo, tx('s.command-center.TodoSection.8', { title: row.title }), tx('s.command-center.TodoSection.9'));

  const rows = todoRows(list);
  const closed = showAll ? rows.closed : rows.closed.slice(0, CLOSED_PREVIEW);
  const hidden = rows.closed.length - closed.length;

  return <section className="home-progress todo-section" aria-label={tx('s.command-center.TodoSection.10')}>
    <header className="home-progress-head">
      <span className="ds-mono-label">{tx('s.command-center.TodoSection.10')}</span>
      <span className="home-progress-meta todo-section-count">{list ? tx('s.command-center.TodoSection.11', { openLength: rows.open.length, days: rows.days, closedLength: rows.closed.length }) : ''}</span>
    </header>
    {!list ? <p className="home-progress-empty">{error ? tx('s.command-center.TodoSection.12') : tx('s.command-center.TodoSection.13')}</p> : null}
    {list && rows.open.length === 0 ? <p className="home-progress-empty">{tx('s.command-center.TodoSection.14')}</p> : null}
    {rows.open.map(row => (
      <div className="home-progress-row todo-row" key={row.key}>
        <span className={`status-dot ${row.tone}`} aria-hidden="true" />
        <span className="home-progress-title">{row.title}</span>
        {row.due ? <span className="home-progress-meta todo-row-due" data-due={row.due.state}>{row.due.text}</span> : null}
        <span className="home-progress-meta">{row.meta}</span>
        <span className="todo-row-actions">
          <button className="home-progress-link" disabled={Boolean(busyId)} onClick={() => complete(row)} type="button">
            {busyId === row.id ? tx('s.command-center.TodoSection.15') : tx('s.command-center.TodoSection.16')}
          </button>
          <button className="home-progress-link" disabled={Boolean(busyId)} onClick={() => dismiss(row)} type="button">{tx('s.command-center.TodoSection.17')}</button>
          <button aria-expanded={moreId === row.id} className="home-progress-link" disabled={Boolean(busyId)} onClick={() => setMoreId(id => (id === row.id ? 0 : row.id))} type="button">
            {tx('s.command-center.TodoSection.23')}{moreId === row.id ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </button>
        </span>
        {moreId === row.id ? <span className="todo-row-more">
          <button className="home-progress-link" disabled={Boolean(busyId)} onClick={() => onCreateIssue(row.source)} type="button"><ListPlus size={13} />{tx('s.command-center.inboxItemsModel.11')}</button>
          <button className="home-progress-link" disabled={Boolean(busyId)} onClick={() => onCreateCron(row.source)} type="button"><CalendarClock size={13} />{tx('s.command-center.inboxItemsModel.12')}</button>
        </span> : null}
      </div>
    ))}
    {rows.closed.length ? <>
      <button aria-expanded={closedOpen} className="home-progress-row is-note todo-closed-toggle" onClick={() => setClosedOpen(open => !open)} type="button">
        {closedOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />} {tx('s.command-center.TodoSection.18')}</button>
      {closedOpen ? closed.map(row => (
        <div className="home-progress-row todo-row is-closed" key={row.key}>
          <span className={`status-dot ${row.tone}`} aria-hidden="true" />
          <span className="home-progress-title">{row.title}</span>
          <span className="home-progress-meta">{row.meta}</span>
          <button className="home-progress-link" disabled={Boolean(busyId)} onClick={() => reopen(row)} type="button">
            {busyId === row.id ? tx('s.command-center.TodoSection.19') : tx('s.command-center.TodoSection.20')}
          </button>
          {row.note ? <span className="todo-row-note">{row.note}</span> : null}
        </div>
      )) : null}
      {closedOpen && hidden > 0 ? <button className="home-progress-row is-note" onClick={() => setShowAll(true)} type="button">{tx('s.command-center.TodoSection.21')} {hidden} {tx('s.command-center.TodoSection.22')}</button> : null}
    </> : null}
  </section>;
}
