import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, History, LoaderCircle } from 'lucide-react';
import { eventsApi } from '../../api/events.js';
import { runsApi } from '../../api/runs.js';
import { RUN_REFRESH_EVENT_TYPES, mergeRunPages, providerLabel, runIssueId, runStatusLabel } from '../runs/runPageModel.js';
import './WorkRunList.css';
import { withAppTimeZone } from '../../utils/appTime.js';
import { tx } from '../../i18n/tx.js';

const RUN_PAGE_SIZE = 10;

// 任务详情右栏顶部：这个任务的每次执行排成一行，点一次就在下面全高展开那次的完整过程（WorkRunPanel）。
export default function WorkRunList({ navigateTo, onSelectRun, onLatestRunChange, onTotalChange, refreshToken = 0, selectedRunId = '', workId }) {
  const [runs, setRuns] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);
  const listVersion = useRef(0);
  const issueId = runIssueId({ work_id: workId });

  const loadRuns = useCallback(async ({ silent = false } = {}) => {
    const version = ++listVersion.current;
    if (!silent) setListLoading(true);
    try {
      const response = await runsApi.getRuns({ page: 1, pageSize: RUN_PAGE_SIZE, workId });
      if (version !== listVersion.current) return;
      const items = response?.items || [];
      setRuns(current => silent ? mergeRunPages(items, current) : items);
      if (!silent) setPage(1);
      setTotal(Number(response?.total || items.length));
      setListError('');
    } catch (error) {
      if (version === listVersion.current) setListError(error.message || tx('s.work.WorkRunList.1'));
    } finally {
      if (version === listVersion.current) setListLoading(false);
    }
  }, [workId]);

  useEffect(() => {
    setRuns([]);
    loadRuns();
  }, [loadRuns]);

  const lastRefreshToken = useRef(refreshToken);
  useEffect(() => {
    if (lastRefreshToken.current === refreshToken) return;
    lastRefreshToken.current = refreshToken;
    loadRuns({ silent: true });
  }, [loadRuns, refreshToken]);

  useEffect(() => { onLatestRunChange?.(runs[0] || null); }, [onLatestRunChange, runs]);
  // 读完第一页才报总数：挂载时的 0 会让任务详情误以为没有执行、把 Tab 换走。
  useEffect(() => { if (!listLoading) onTotalChange?.(total); }, [listLoading, onTotalChange, total]);

  // 与执行记录页同一组生命周期事件，只刷新本任务的执行列表。
  const refreshTimer = useRef(0);
  useEffect(() => {
    const unsubscribe = eventsApi.subscribeToEvents((event) => {
      if (!RUN_REFRESH_EVENT_TYPES.has(event?.type)) return;
      if (issueId && event?.issue_id && Number(event.issue_id) !== issueId) return;
      if (refreshTimer.current) return;
      refreshTimer.current = window.setTimeout(() => {
        refreshTimer.current = 0;
        loadRuns({ silent: true });
      }, 250);
    });
    return () => {
      window.clearTimeout(refreshTimer.current);
      refreshTimer.current = 0;
      unsubscribe();
    };
  }, [issueId, loadRuns]);

  const loadMore = async () => {
    if (loadingMore) return;
    setLoadingMore(true);
    try {
      const response = await runsApi.getRuns({ page: page + 1, pageSize: RUN_PAGE_SIZE, workId });
      setRuns(current => mergeRunPages(current, response?.items || []));
      setPage(page + 1);
      setTotal(Number(response?.total || total));
    } catch (error) {
      setListError(error.message || tx('s.work.WorkRunList.2'));
    } finally {
      setLoadingMore(false);
    }
  };

  if (listLoading && runs.length === 0) {
    return <div className="work-section-empty"><LoaderCircle className="is-spinning" size={16} /><span>{tx('s.work.WorkRunList.3')}</span></div>;
  }
  if (listError && runs.length === 0) {
    return <div className="work-resource-error" role="alert">{listError}<button onClick={() => loadRuns()} type="button">{tx('s.work.WorkRunList.4')}</button></div>;
  }
  if (runs.length === 0) {
    return <div className="work-section-empty"><History size={16} /><span>{tx('s.work.WorkRunList.5')}</span></div>;
  }

  return (
    <div className={onSelectRun ? 'run-history-options' : 'work-run-list'}>
      {listError ? <div className="work-resource-error" role="alert">{listError}</div> : null}
      {onSelectRun ? runs.map((run, index) => (
        <button
          aria-current={run.id === selectedRunId || undefined}
          className="run-history-option"
          key={run.id}
          onClick={() => onSelectRun(run.id)}
          type="button"
        >
          <span>{tx('s.work.WorkRunList.6')} {run.sequence || total - index} {tx('s.work.WorkRunList.7')}</span>
          <small>{runStatusLabel(run.status)} · {formatTime(run.started_at || run.created_at)}</small>
          {run.id === selectedRunId && <Check aria-hidden="true" size={13} />}
        </button>
      )) : (
        // 2026-12-07 任务详情左右分栏：右栏顶部一行横向切换「第 3 次 · 失败 | 第 2 次 · 成功」，取代纵向列表。
        <div aria-label={tx('s.work.WorkRunList.8')} className="work-run-chips" role="tablist">
          {runs.map((run, index) => {
            const error = run.status === 'failed' ? run.legacy?.error || '' : '';
            const current = run.id === selectedRunId;
            return (
              <button
                aria-selected={current}
                className="work-run-chip"
                data-status={run.status || 'unknown'}
                key={run.id}
                onClick={() => { if (!current) navigateTo?.('tasks', workId, '', '', { runId: run.id, replace: true }); }}
                role="tab"
                title={[`${providerLabel(run.provider)} · ${run.attempt_count || 1} ${tx('s.work.WorkRunList.9')} ${formatTime(run.started_at || run.created_at)}${run.ended_at ? ` → ${formatTime(run.ended_at)}` : ''}`, error].filter(Boolean).join('\n')}
                type="button"
              >
                <i aria-hidden="true" />
                <span>{tx('s.work.WorkRunList.13', { value: run.sequence || total - index })}</span>
                <small>{runStatusLabel(run.status)}</small>
              </button>
            );
          })}
        </div>
      )}
      {runs.length < total ? (
        <button className="work-run-list-more" disabled={loadingMore} onClick={loadMore} type="button">
          {loadingMore ? tx('s.work.WorkRunList.11') : tx('s.work.WorkRunList.12', { value: total - runs.length })}
        </button>
      ) : null}
    </div>
  );
}

function formatTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', withAppTimeZone({ hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }));
}
