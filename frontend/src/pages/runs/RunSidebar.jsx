import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { List, Loader2, RotateCw, Terminal } from 'lucide-react';
import TurtleLoader from '../../components/TurtleLoader';
import { formatDateTime } from '../../utils/appTime.js';
import { providerLabel, runIssueId, runStatusLabel } from './runPageModel.js';

const RUNS_APP_SIDEBAR_SLOT_ID = 'sessions-app-sidebar-slot';
const LIST_TIME_FORMAT = { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' };

export default function RunSidebar({
  fullPage,
  error,
  hasMore,
  loading,
  loadingMore,
  refreshing,
  onLoadMore,
  onNewProviderSession,
  onRefresh,
  onSelectRun,
  onShowAll,
  runs,
  selectedRunId,
}) {
  const scroll = useRef(null);
  const overviewScroll = useRef(0);
  const [portalTarget, setPortalTarget] = useState(null);

  useEffect(() => {
    setPortalTarget(document.getElementById(RUNS_APP_SIDEBAR_SLOT_ID));
  }, []);

  useLayoutEffect(() => {
    if (fullPage && scroll.current) scroll.current.scrollTop = overviewScroll.current;
  }, [fullPage]);

  const loadOnScroll = (event) => {
    const target = event.currentTarget;
    if (fullPage) overviewScroll.current = target.scrollTop;
    if (hasMore && !loadingMore && target.scrollHeight - target.scrollTop - target.clientHeight <= 120) {
      onLoadMore();
    }
  };

  const list = (
    <section aria-label="执行记录" className={fullPage ? 'runs-list-page' : 'sessions-app-sidebar-panel runs-app-sidebar-panel'}>
      <header className="runs-sidebar-heading">
        {fullPage ? <h1>执行记录</h1> : (
          <button className="btn btn-secondary" onClick={onShowAll} type="button"><List size={14} />全部记录</button>
        )}
        <div className="runs-list-actions">
          {fullPage ? (
            <button className="btn btn-secondary" onClick={onNewProviderSession} title="与编程工具开始独立会话" type="button">
              <Terminal size={14} />新建编程会话
            </button>
          ) : null}
          <button aria-busy={refreshing} aria-label="刷新执行记录" className="runs-sidebar-refresh" disabled={refreshing} onClick={onRefresh} type="button">
            <RotateCw className={refreshing ? 'animate-spin' : ''} size={13} />
          </button>
        </div>
      </header>

      <div className="runs-sidebar-scroll" onScroll={loadOnScroll} ref={scroll}>
        {loading && runs.length === 0 ? (
          <div className="session-list-loading"><TurtleLoader compact label="正在读取执行记录…" /></div>
        ) : runs.length === 0 && error ? (
          <div className="runs-sidebar-empty" role="alert">
            <p>{error}</p><button className="btn btn-secondary" onClick={onRefresh} type="button">重试</button>
          </div>
        ) : runs.length === 0 ? (
          <div className="runs-sidebar-empty">暂无执行记录，任务开始执行后会显示在这里。</div>
        ) : (
          <div className="runs-sidebar-list">
            {runs.map(run => {
              const issue = runIssueId(run);
              const startedAt = run.started_at || run.created_at;
              return (
                <button
                  aria-current={selectedRunId === run.id ? 'true' : undefined}
                  className={`run-sidebar-row ${selectedRunId === run.id ? 'active' : ''}`}
                  key={run.id}
                  onClick={() => onSelectRun(run.id)}
                  type="button"
                >
                  <span className="run-sidebar-title">{run.work_title || '未命名任务'}</span>
                  <span className="run-sidebar-work">{issue ? `#${issue} · ` : ''}{run.sequence ? `第 ${run.sequence} 次执行` : '执行序号未知'}</span>
                  <span className="run-sidebar-meta">
                    <span className={`run-status-dot ${run.status || 'unknown'}`} />
                    {runStatusLabel(run.status)} · {providerLabel(run.provider)}
                    {fullPage && run.attempt_count > 1 ? ` · ${run.attempt_count} 次尝试` : ''}
                  </span>
                  <time className="run-sidebar-time" dateTime={startedAt || undefined} title={startedAt ? formatDateTime(startedAt) : undefined}>
                    {startedAt ? formatDateTime(startedAt, LIST_TIME_FORMAT) : '时间未知'}
                  </time>
                </button>
              );
            })}
            {hasMore ? (
              <button className="runs-sidebar-load-more" disabled={loadingMore} onClick={onLoadMore} type="button">
                {loadingMore ? <Loader2 className="is-spinning" size={14} /> : null}
                继续加载
              </button>
            ) : null}
          </div>
        )}
      </div>
    </section>
  );
  return fullPage ? list : portalTarget && createPortal(list, portalTarget);
}
