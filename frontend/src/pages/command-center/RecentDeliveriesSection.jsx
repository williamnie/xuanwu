import RemoteProjectBadge from '../../components/RemoteProjectBadge.jsx';
import { useProjectNodes } from '../../store/useProjectNodes.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Copy,
  ExternalLink,
  GitCommitHorizontal,
  PackageCheck,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { commandCenterApi } from '../../api/commandCenter.js';
import { eventsApi } from '../../api/events.js';
import { message as toast } from '../../store/toastStore.js';
import { displayRef } from '../handoffPageModel.js';
import { recentDeliveryView } from './recentDeliveriesModel.js';
import './RecentDeliveriesSection.css';
import { getAppLocale, withAppTimeZone } from '../../utils/appTime.js';

const RECENT_DELIVERY_LIMIT = 5;
const REFRESH_INTERVAL_MS = 30_000;

export default function RecentDeliveriesSection({ limit = RECENT_DELIVERY_LIMIT, navigateTo, projects = [] }) {
  const nodesById = useProjectNodes();
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const requestRef = useRef(null);

  const load = useCallback(async ({ silent = false } = {}) => {
    if (requestRef.current) return requestRef.current.promise;
    if (!silent) setLoading(true);
    const controller = new AbortController();
    const promise = commandCenterApi.getSummary({
      limit,
      sections: ['recent_deliveries'],
    }, { signal: controller.signal });
    requestRef.current = { controller, promise };
    try {
      const response = await promise;
      const section = response?.sections?.recent_deliveries;
      if (!section || section.status !== 'ok') {
        throw new Error(section?.error?.message || 'Recent Deliveries 分区暂不可用');
      }
      const snapshots = Array.isArray(section.items) ? section.items : [];
      setSummary({
        compatibility: response.compatibility || null,
        detailFailures: 0,
        section: { ...section, items: snapshots },
      });
      setError('');
    } catch (loadError) {
      if (loadError?.name !== 'AbortError') setError(loadError.message || '加载 Recent Deliveries 失败');
    } finally {
      if (requestRef.current?.promise === promise) requestRef.current = null;
      if (!silent) setLoading(false);
    }
  }, [limit]);

  useEffect(() => {
    load();
    return () => {
      const activeRequest = requestRef.current;
      requestRef.current = null;
      activeRequest?.controller.abort();
    };
  }, [load]);

  useEffect(() => {
    const interval = window.setInterval(() => load({ silent: true }), REFRESH_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [load]);

  useEffect(() => {
    let timer = 0;
    const unsubscribe = eventsApi.subscribeToEvents((event) => {
      if (timer || event.type !== 'handoff.notification') return;
      timer = window.setTimeout(() => {
        timer = 0;
        load({ silent: true });
      }, 250);
    });
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [load]);

  const projectNames = useMemo(
    () => new Map(projects.map(project => [project.id, project.name])),
    [projects],
  );
  const items = summary?.section?.items || [];

  const openHandoff = (item) => {
    const route = recentDeliveryView(item).detailRoute;
    if (!route) {
      toast.error('Handoff 链接无效，已阻止打开');
      return;
    }
    navigateTo?.(route.page, route.workId || item.work_id, '', route.handoffId);
  };

  const copyRef = async (value, label) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} 已复制`);
    } catch {
      toast.error(`${label} 复制失败`);
    }
  };

  return (
    <section className="recent-deliveries-section e2b-terminal-window" aria-busy={loading}>
      <div className="e2b-window-header">
        <div className="e2b-window-dots">
          <span className="e2b-dot red" />
          <span className="e2b-dot yellow" />
          <span className="e2b-dot green" />
        </div>
        <div className="e2b-window-title">
          <span className="e2b-window-tag">04 DELIVERED_ARTIFACTS</span>
        </div>
        <div className="e2b-window-meta">
          <span className="e2b-meta-code font-mono">[STATUS: VERIFIED]</span>
        </div>
      </div>
      <header className="recent-deliveries-header">
        <div>
          <div className="recent-deliveries-kicker"><PackageCheck size={15} /> DELIVERED</div>
          <h3>最近完成</h3>
        </div>
        <div className="recent-deliveries-header-actions">
          {summary?.section?.freshness?.is_stale || summary?.detailFailures > 0 ? (
            <span className="recent-deliveries-freshness stale" title={summary?.detailFailures > 0 ? '部分 Handoff detail 刷新失败，当前显示聚合快照' : ''}>
              <AlertTriangle size={13} /> {summary?.detailFailures > 0 ? '部分状态未刷新' : '数据可能过期'}
            </span>
          ) : null}
          <span className="recent-deliveries-count">{summary ? summary.section.counts?.total ?? items.length : '—'}</span>
          <button aria-label="刷新最近交付" disabled={loading} onClick={() => load()} type="button">
            <RefreshCw className={loading ? 'is-spinning' : ''} size={15} />
          </button>
        </div>
      </header>

      {error ? (
        <div className="recent-deliveries-state error" role="alert">
          <AlertTriangle size={16} />
          <div><strong>最近交付暂不可用</strong><span>{error}</span></div>
          <button onClick={() => load()} type="button">重试</button>
        </div>
      ) : loading && !summary ? (
        <div className="recent-deliveries-state empty">
          <RefreshCw className="is-spinning" size={16} />
          <strong>正在读取最近交付…</strong>
        </div>
      ) : items.length === 0 ? (
        <div className="recent-deliveries-state empty">
          <PackageCheck size={16} />
          <strong>还没有交付记录</strong>
          <span>任务产生交付结果后，会显示内容摘要与验证状态。</span>
          <button onClick={() => navigateTo?.('tasks', null, '', '', { scope: 'done' })} type="button">查看已完成的任务</button>
        </div>
      ) : (
        <div aria-label="最近交付列表" className="recent-deliveries-list" role="region" tabIndex={0}>
          {items.map(item => {
            const view = recentDeliveryView(item);
            return (
              <article className={`recent-delivery-card ${view.statusTone}`} key={item.id}>
                <div className="recent-delivery-topline">
                  <span className="recent-delivery-project"><RemoteProjectBadge project={projects.find(project => project.id === item.project_id)} nodesById={nodesById} /> {projectNames.get(item.project_id) || item.project_id}</span>
                  <span className="recent-delivery-status" data-tone={view.statusTone}><i />{view.statusLabel}</span>
                </div>

                <button className="recent-delivery-title" onClick={() => openHandoff(item)} type="button">
                  {item.issue?.id ? `#${item.issue.id} ` : ''}{item.issue?.title || item.summary}
                </button>

                <p className="recent-delivery-summary">{item.summary || `${view.modeLabel} · ${view.statusLabel}`}</p>

                <div className="recent-delivery-badges">
                  <span className={view.evidencePassed ? 'evidence passed' : 'evidence'}>
                    <CheckCircle2 size={13} /> {view.evidenceLabel}
                  </span>
                  <span className={view.riskCount > 0 ? 'risk active' : 'risk'}>
                    <ShieldAlert size={13} /> {view.riskLabel}
                  </span>
                </div>

                <details className="recent-delivery-details">
                  <summary>查看交付记录</summary>
                  <p>{item.summary}</p>
                <div className="recent-delivery-status-grid">
                  <div><span>Mode</span><strong>{view.modeLabel}</strong></div>
                  <div><span>Review</span><strong data-state={view.reviewState}>{view.reviewLabel}</strong></div>
                  <div><span>{view.operationLabel}</span><strong data-state={view.status}>{view.statusLabel}</strong></div>
                </div>

                <div className="recent-delivery-refs">
                  {view.refs.slice(-2).map(ref => (
                    <div key={`${ref.label}:${ref.value}`}>
                      <span>{ref.label}</span>
                      <code title={ref.value}>{displayRef(ref.value, 18, 9)}</code>
                    </div>
                  ))}
                </div>

                </details>
                <div className="recent-delivery-actions">
                  <button onClick={() => copyRef(view.primaryRef, view.refs.at(-1)?.label || 'Handoff ID')} type="button">
                    <Copy size={13} /> 复制引用
                  </button>
                  {view.externalHref ? (
                    <a href={view.externalHref} rel="noreferrer noopener" target="_blank"><ExternalLink size={13} /> 查看 PR</a>
                  ) : null}
                  <button className="open" onClick={() => openHandoff(item)} type="button">
                    查看结果 <ArrowUpRight size={13} />
                  </button>
                </div>

                <footer>
                  <GitCommitHorizontal size={13} />
                  <span>{formatTime(item.updated_at)}</span>
                  {item.delivery_status?.refreshed_at ? <span>状态刷新于 {formatTime(item.delivery_status.refreshed_at)}</span> : null}
                </footer>
              </article>
            );
          })}
        </div>
      )}

    </section>
  );
}

function formatTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString(getAppLocale(), withAppTimeZone({ hour12: false })) : value;
}
