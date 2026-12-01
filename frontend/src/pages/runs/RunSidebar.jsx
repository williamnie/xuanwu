import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, MessageSquarePlus, RotateCw } from 'lucide-react';
import TurtleLoader from '../../components/TurtleLoader';
import { formatDateTime } from '../../utils/appTime.js';
import { providerLabel, runIssueId, runStatusLabel } from './runPageModel.js';
import { tx } from '../../i18n/tx.js';

const RUNS_APP_SIDEBAR_SLOT_ID = 'sessions-app-sidebar-slot';
const LIST_TIME_FORMAT = { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' };

export default function RunSidebar({
  error,
  hasMore,
  loading,
  loadingMore,
  refreshing,
  onLoadMore,
  onNewProviderSession,
  onRefresh,
  onSelectRun,
  runs,
  selectedWorkId,
}) {
  const [portalTarget, setPortalTarget] = useState(null);
  useEffect(() => {
    setPortalTarget(document.getElementById(RUNS_APP_SIDEBAR_SLOT_ID));
  }, []);
  if (!portalTarget) return null;

  const loadOnScroll = (event) => {
    const target = event.currentTarget;
    if (hasMore && !loadingMore && target.scrollHeight - target.scrollTop - target.clientHeight <= 120) {
      onLoadMore();
    }
  };

  return createPortal((
    <section aria-label={tx('s.runs.RunSidebar.1')} className="sessions-app-sidebar-panel runs-app-sidebar-panel">
      <div className="sidebar-shortcut-items">
        <button className="sidebar-shortcut-item runs-new-session-button" onClick={onNewProviderSession} title={tx('s.runs.RunSidebar.2')} type="button">
          <span className="sidebar-shortcut-item-icon"><MessageSquarePlus size={16} /></span>
          <span>{tx('s.runs.RunSidebar.3')}</span>
        </button>
      </div>
      <header className="runs-sidebar-heading">
        <h2 className="sidebar-section-title font-mono">{tx('s.runs.RunSidebar.1')}</h2>
        <button aria-busy={refreshing} aria-label={tx('s.runs.RunSidebar.4')} className="runs-sidebar-refresh" disabled={refreshing} onClick={onRefresh} type="button">
          <RotateCw className={refreshing ? 'animate-spin' : ''} size={13} />
        </button>
      </header>
      <div className="runs-sidebar-scroll" onScroll={loadOnScroll}>
        {loading && runs.length === 0 ? (
          <div className="session-list-loading"><TurtleLoader compact label={tx('s.runs.RunSidebar.5')} /></div>
        ) : runs.length === 0 && error ? (
          <div className="runs-sidebar-empty" role="alert">
            <p>{error}</p><button className="btn btn-secondary" onClick={onRefresh} type="button">{tx('s.runs.RunSidebar.6')}</button>
          </div>
        ) : runs.length === 0 ? (
          <div className="runs-sidebar-empty">{tx('s.runs.RunSidebar.7')}</div>
        ) : (
          <div className="runs-sidebar-list">
            {runs.map(run => {
              const workId = run.work_id || run.id;
              return <RunTaskRow key={workId} onSelectRun={onSelectRun} run={run} selected={workId === selectedWorkId} />;
            })}
            {hasMore ? (
              <button className="runs-sidebar-load-more" disabled={loadingMore} onClick={onLoadMore} type="button">
                {loadingMore ? <Loader2 className="is-spinning" size={14} /> : null}{tx('s.runs.RunSidebar.8')}</button>
            ) : null}
          </div>
        )}
      </div>
    </section>
  ), portalTarget);
}

function RunTaskRow({ onSelectRun, run, selected }) {
  const issue = runIssueId(run);
  const title = run.work_title || tx('s.runs.RunSidebar.9');
  const startedAt = run.started_at || run.created_at;
  return (
    <button
      aria-current={selected ? 'true' : undefined}
      className={`run-sidebar-row${selected ? ' active' : ''}`}
      onClick={() => onSelectRun(run.id)}
      title={issue ? `#${issue} · ${title}` : title}
      type="button"
    >
      <span className="run-sidebar-line">
        <span className="run-sidebar-title">{title}</span>
        {run.run_count > 0 ? (
          <span aria-label={tx('s.runs.RunSidebar.10', { run_count: run.run_count })} className="nav-badge run-sidebar-count">{run.run_count} {tx('s.runs.RunSidebar.11')}</span>
        ) : null}
      </span>
      <span className="run-sidebar-line">
        <span className="run-sidebar-meta">
          <span aria-hidden="true" className={`run-status-dot ${run.status || 'unknown'}`} />
          <span>{runStatusLabel(run.status)} · {providerLabel(run.provider)}</span>
        </span>
        {startedAt ? (
          <time className="run-sidebar-time" dateTime={startedAt} title={formatDateTime(startedAt)}>
            {formatDateTime(startedAt, LIST_TIME_FORMAT)}
          </time>
        ) : null}
      </span>
    </button>
  );
}
