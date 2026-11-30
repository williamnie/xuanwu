import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { inboxItemsApi } from '../../api/inboxItems.js';
import { eventsApi, isStreamingEvent } from '../../api/events.js';
import { message as toast } from '../../store/toastStore.js';
import { isInboxRefreshEvent } from './inboxController.js';
import { todoRows } from './todoListModel.js';
import './HomeProgress.css';
import './TodoSection.css';

const CLOSED_PREVIEW = 5;

// 待办（2026-11-23）：这里列出全部开着的，加上最近关掉的（你点的、你回复后玄武关的），关错了可以重新打开。
// 开着的行可以直接完成 / 忽略：「先不做」记下的待办只在这里，不在上面出卡（2026-11-30）。
export default function TodoSection() {
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const [closedOpen, setClosedOpen] = useState(false);
  const loading = useRef(false);

  const load = useCallback(async () => {
    if (loading.current) return;
    loading.current = true;
    try { setList(await inboxItemsApi.listTodos(14)); setError(''); }
    catch (loadError) { setError(loadError?.message || '读不到待办'); }
    finally { loading.current = false; }
  }, []);

  useEffect(() => {
    load();
    let timer = 0;
    const unsubscribe = eventsApi.subscribeToEvents(event => {
      if (timer || isStreamingEvent(event) || !isInboxRefreshEvent(event)) return;
      timer = window.setTimeout(() => { timer = 0; load(); }, 500);
    });
    return () => { window.clearTimeout(timer); unsubscribe(); };
  }, [load]);

  const act = async (row, call, done, failed) => {
    if (busyId) return;
    setBusyId(row.id);
    try {
      await call(row.id);
      toast.success(done);
      await load();
    } catch (actError) {
      toast.error(`${failed}：${actError?.message || '请稍后再试'}`);
      await load();
    } finally { setBusyId(0); }
  };
  const reopen = row => act(row, inboxItemsApi.reopenTodo, '已重新打开', '没能重新打开');
  const complete = row => act(row, inboxItemsApi.completeTodo, `已完成 · ${row.title}`, '没能标为完成');
  const dismiss = row => act(row, inboxItemsApi.dismissTodo, `已忽略 · ${row.title}`, '没能忽略');

  const rows = todoRows(list);
  const closed = showAll ? rows.closed : rows.closed.slice(0, CLOSED_PREVIEW);
  const hidden = rows.closed.length - closed.length;

  return <section className="home-progress todo-section" aria-label="待办">
    <header className="home-progress-head">
      <span className="ds-mono-label">待办</span>
      <span className="home-progress-meta todo-section-count">{list ? `开着 ${rows.open.length} · 最近 ${rows.days} 天关掉 ${rows.closed.length}` : ''}</span>
    </header>
    {!list ? <p className="home-progress-empty">{error ? '读不到待办，稍后会自动重试。' : '正在读…'}</p> : null}
    {list && rows.open.length === 0 ? <p className="home-progress-empty">没有开着的待办。</p> : null}
    {rows.open.map(row => (
      <div className="home-progress-row todo-row" key={row.key}>
        <span className={`status-dot ${row.tone}`} aria-hidden="true" />
        <span className="home-progress-title">{row.title}</span>
        <span className="home-progress-meta">{row.meta}</span>
        <span className="todo-row-actions">
          <button className="home-progress-link" disabled={Boolean(busyId)} onClick={() => complete(row)} type="button">
            {busyId === row.id ? '处理中…' : '完成'}
          </button>
          <button className="home-progress-link" disabled={Boolean(busyId)} onClick={() => dismiss(row)} type="button">忽略</button>
        </span>
      </div>
    ))}
    {rows.closed.length ? <>
      <button aria-expanded={closedOpen} className="home-progress-row is-note todo-closed-toggle" onClick={() => setClosedOpen(open => !open)} type="button">
        {closedOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />} 最近关掉的
      </button>
      {closedOpen ? closed.map(row => (
        <div className="home-progress-row todo-row is-closed" key={row.key}>
          <span className={`status-dot ${row.tone}`} aria-hidden="true" />
          <span className="home-progress-title">{row.title}</span>
          <span className="home-progress-meta">{row.meta}</span>
          <button className="home-progress-link" disabled={Boolean(busyId)} onClick={() => reopen(row)} type="button">
            {busyId === row.id ? '正在打开…' : '重新打开'}
          </button>
          {row.note ? <span className="todo-row-note">{row.note}</span> : null}
        </div>
      )) : null}
      {closedOpen && hidden > 0 ? <button className="home-progress-row is-note" onClick={() => setShowAll(true)} type="button">还有 {hidden} 条</button> : null}
    </> : null}
  </section>;
}
