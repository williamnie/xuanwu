import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { commandCenterApi } from '../../api/commandCenter.js';
import { eventsApi, isStreamingEvent } from '../../api/events.js';
import { message as toast } from '../../store/toastStore.js';
import { deliveryLineItems, progressRows, systemLine } from './homeProgressModel.js';
import './HomeProgress.css';

const REFRESH_EVENTS = /^(issue|run|work|handoff)\./;

// 待我处理下半部分（personal-agent-experience 10.1）：Pi 在做的几行摘要（点进执行记录）、最近交付一行、底部状态一行。
// 控制执行的按钮都在执行记录里，这里只放跳转。
export default function HomeProgress({ backendOnline, navigateTo, queued = 0, automations = 0 }) {
  const [summary, setSummary] = useState(null);
  const [error, setError] = useState('');
  const requestRef = useRef(null);

  const load = useCallback(async () => {
    if (requestRef.current) return;
    const controller = new AbortController();
    const promise = commandCenterApi.getSummary(
      { limit: 5, sections: ['active_work', 'recent_deliveries', 'system_health'] },
      { signal: controller.signal },
    );
    requestRef.current = { controller, promise };
    try {
      setSummary(await promise);
      setError('');
    } catch (loadError) {
      if (loadError?.name !== 'AbortError') setError(loadError.message || '读不到进展');
    } finally {
      if (requestRef.current?.promise === promise) requestRef.current = null;
    }
  }, []);

  useEffect(() => {
    load();
    return () => {
      const activeRequest = requestRef.current;
      requestRef.current = null;
      activeRequest?.controller.abort();
    };
  }, [load]);
  useEffect(() => {
    let timer = 0;
    const unsubscribe = eventsApi.subscribeToEvents(event => {
      if (timer || isStreamingEvent(event) || !REFRESH_EVENTS.test(String(event?.type || ''))) return;
      timer = window.setTimeout(() => { timer = 0; load(); }, 500);
    });
    return () => { window.clearTimeout(timer); unsubscribe(); };
  }, [load]);

  const sections = summary?.sections || {};
  const rows = progressRows(sections.active_work);
  const deliveries = deliveryLineItems(sections.recent_deliveries);
  const status = systemLine({ backendOnline, health: sections.system_health, error });
  const open = row => (row.runId ? navigateTo('runs', null, row.runId) : navigateTo('tasks', row.workId));
  const openDelivery = item => {
    if (!item.route) { toast.error('这个交付的链接无效'); return; }
    navigateTo(item.route.page, item.route.workId || item.workId, '', item.route.handoffId);
  };
  const hidden = Math.max(0, (sections.active_work?.counts?.total || 0) - rows.length);
  const more = [hidden ? `还有 ${hidden} 个在进行` : '', queued ? `排队 ${queued} 个` : '', automations ? `自动化 ${automations} 个开着` : ''].filter(Boolean).join(' · ');

  return <>
    <section className="home-progress" aria-label="Pi 在做的">
      <header className="home-progress-head">
        <span className="ds-mono-label">Pi 在做的</span>
        <button className="home-progress-link" onClick={() => navigateTo('runs')} type="button">执行记录 <ArrowRight size={13} /></button>
      </header>
      {rows.length === 0 ? <p className="home-progress-empty">{summary ? '现在没有在跑的任务。' : error ? '读不到进展，稍后会自动重试。' : '正在读…'}</p> : null}
      {rows.map(row => (
        <button className="home-progress-row" key={row.key} onClick={() => open(row)} type="button">
          <span className={`status-dot ${row.tone}`} aria-hidden="true" />
          <span className="home-progress-title">{row.title}</span>
          <span className="home-progress-meta">{row.meta}</span>
        </button>
      ))}
      {more ? (
        <button className="home-progress-row is-note" onClick={() => navigateTo('tasks', null, '', '', { scope: 'active' })} type="button">{more}</button>
      ) : null}
    </section>

    {deliveries.items.length ? (
      <section className="home-progress home-progress-line" aria-label="最近交付">
        <span className="ds-mono-label">最近交付</span>
        <span className="home-progress-deliveries">
          {deliveries.items.map((item, index) => (
            <span key={item.key}>{index ? '、' : ''}<button className="home-progress-inline" onClick={() => openDelivery(item)} type="button">{item.title}</button></span>
          ))}
        </span>
        <button className="home-progress-link" onClick={() => navigateTo('tasks', null, '', '', { scope: 'done' })} type="button">全部 <ArrowRight size={13} /></button>
      </section>
    ) : null}

    <footer className="home-status-line">
      <span className={`status-dot ${status.tone}`} aria-hidden="true" />
      <span>{status.text}</span>
      {status.detail ? <span>{status.detail}</span> : null}
      <button className="home-progress-inline" onClick={() => navigateTo('analytics')} type="button">自动运维与统计</button>
    </footer>
  </>;
}
