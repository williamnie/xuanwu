import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { commandCenterApi } from '../../api/commandCenter.js';
import { eventsApi, isStreamingEvent } from '../../api/events.js';
import { message as toast } from '../../store/toastStore.js';
import { deliveryRows, progressRows, systemLine } from './homeProgressModel.js';
import './HomeProgress.css';
import { tx } from '../../i18n/tx.js';

const REFRESH_EVENTS = /^(issue|run|work|handoff)\./;

// 待我处理「要你拍板」以下（personal-agent-experience 10.1）：最近交付（带结果，紧跟要你拍板）、children（待办、你的会话）、
// 玄武在做的几行摘要（点进执行记录）、底部状态一行。一条 summary 请求供全部分区。
// 控制执行的按钮都在执行记录里，这里只放跳转。
export default function HomeProgress({ backendOnline, children = null, navigateTo, queued = 0, automations = 0 }) {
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
      if (loadError?.name !== 'AbortError') setError(loadError.message || tx('s.command-center.HomeProgress.1'));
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
  const deliveries = deliveryRows(sections.recent_deliveries);
  const awaitingDeployment = sections.recent_deliveries?.awaiting_deployment ?? [];
  const status = systemLine({ backendOnline, health: sections.system_health, error });
  // 执行过程在任务详情里看（2026-12-07）；没有所属任务的执行才去执行记录路由。
  const open = row => (row.workId ? navigateTo('tasks', row.workId, '', '', row.runId ? { runId: row.runId } : {}) : row.runId ? navigateTo('runs', null, row.runId) : null);
  const openDelivery = item => {
    if (!item.route) { toast.error(tx('s.command-center.HomeProgress.2')); return; }
    navigateTo(item.route.page, item.route.workId || item.workId, '', item.route.handoffId);
  };
  const hidden = Math.max(0, (sections.active_work?.counts?.total || 0) - rows.length);
  const more = [hidden ? tx('s.command-center.HomeProgress.3', { hidden }) : '', queued ? tx('s.command-center.HomeProgress.4', { queued }) : '', automations ? tx('s.command-center.HomeProgress.5', { automations }) : ''].filter(Boolean).join(' · ');

  return <>
    {deliveries.length ? (
      <section className="home-progress" aria-label={tx('s.command-center.HomeProgress.11')}>
        <header className="home-progress-head">
          <span className="ds-mono-label">{tx('s.command-center.HomeProgress.11')}</span>
          <button className="home-progress-link" onClick={() => navigateTo('tasks', null, '', '', { scope: 'done' })} type="button">{tx('s.command-center.HomeProgress.13')} <ArrowRight size={13} /></button>
        </header>
        {deliveries.map(item => (
          <div className="home-progress-row is-delivery" key={item.key}>
            <span className={`status-dot ${item.tone}`} aria-hidden="true" />
            <div className="home-progress-delivery">
              <button className="home-progress-inline home-progress-title" onClick={() => openDelivery(item)} type="button">{item.title}</button>
              {item.time ? <span className="home-progress-meta">{item.time}</span> : null}
              {item.result ? <p className="home-progress-result">{item.result}</p> : null}
            </div>
          </div>
        ))}
      </section>
    ) : null}

    {awaitingDeployment.length ? (
      <section className="home-progress" aria-label={tx('s.command-center.HomeProgress.awaitingDeployment')}>
        <header className="home-progress-head">
          <span className="ds-mono-label">{tx('s.command-center.HomeProgress.awaitingDeployment')}</span>
        </header>
        {awaitingDeployment.map(item => (
          <button className="home-progress-row" key={item.id} onClick={() => navigateTo('tasks', `xw:work:issues:${item.id}`)} type="button">
            <span className="status-dot idle" aria-hidden="true" />
            <span className="home-progress-title">{item.title}</span>
            <span className="home-progress-meta">{item.project_id}</span>
          </button>
        ))}
      </section>
    ) : null}

    {children}

    <section className="home-progress" aria-label={tx('s.command-center.HomeProgress.6')}>
      <header className="home-progress-head">
        <span className="ds-mono-label">{tx('s.command-center.HomeProgress.6')}</span>
        <button className="home-progress-link" onClick={() => navigateTo('tasks', null, '', '', { scope: 'running' })} type="button">{tx('s.command-center.HomeProgress.7')} <ArrowRight size={13} /></button>
      </header>
      {rows.length === 0 ? <p className="home-progress-empty">{summary ? tx('s.command-center.HomeProgress.8') : error ? tx('s.command-center.HomeProgress.9') : tx('s.command-center.HomeProgress.10')}</p> : null}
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

    <footer className="home-status-line">
      <span className={`status-dot ${status.tone}`} aria-hidden="true" />
      <span>{status.text}</span>
      {status.detail ? <span>{status.detail}</span> : null}
      <button className="home-progress-inline" onClick={() => navigateTo('analytics')} type="button">{tx('s.command-center.HomeProgress.14')}</button>
    </footer>
  </>;
}
