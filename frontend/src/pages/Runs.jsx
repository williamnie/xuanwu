import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { History } from 'lucide-react';
import { eventsApi } from '../api/events.js';
import { useRefreshFeedback, useVisibleListRefresh } from '../utils/useVisibleListRefresh.js';
import { runsApi } from '../api/runs.js';
import TurtleLoader from '../components/TurtleLoader';
import { message as toast } from '../store/toastStore';
import Sessions from './Sessions.jsx';
import RunContextBar from './runs/RunContextBar.jsx';
import RunDetail from './runs/RunDetail.jsx';
import { NewProviderSessionNotice, RunLoadError } from './runs/RunDetailPrimitives.jsx';
import RunSidebar from './runs/RunSidebar.jsx';
import MySessions from './work/MySessions.jsx';
import {
  RUN_REFRESH_EVENT_TYPES,
  mergeRunGroups,
  runProviderSessionRef,
} from './runs/runPageModel.js';
import './runs/Runs.css';
import { tx } from '../i18n/tx.js';

const RUN_PAGE_SIZE = 30;

export default function Runs({ navigateTo, onMobileSidebarAction, onOpenRunList, onPageContextChange, selectedRunId = '', selectedSessionId = '' }) {
  const [runs, setRuns] = useState([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const [loading, setLoading] = useState(true);
  const { spinning, beginRefresh } = useRefreshFeedback();
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  // 2026-12-07：执行记录不再单独成页。不带参数打开是任务页的「我的会话」；带 runId 的旧链接
  // 读到所属任务后改道到任务详情（replace，不留回退死循环），只有不属于任何任务的执行才留在这里看。
  const [surface, setSurface] = useState(initialSurface(selectedRunId, selectedSessionId));
  const [activeRunId, setActiveRunId] = useState(selectedRunId);
  const [runDetail, setRunDetail] = useState(null);
  const [detailError, setDetailError] = useState('');
  const [detailReloadToken, setDetailReloadToken] = useState(0);
  const listRequest = useRef(null);
  const listController = useRef(null);
  const loadMoreController = useRef(null);

  const loadFirstPage = useCallback(async ({ silent = false } = {}) => {
    if (listRequest.current) {
      await listRequest.current.catch(() => {});
      return undefined;
    }
    if (!silent) setLoading(true);
    if (!silent && loadMoreController.current) {
      loadMoreController.current.abort();
      loadMoreController.current = null;
      setLoadingMore(false);
    }
    const controller = new AbortController();
    listController.current = controller;
    const finishRefresh = beginRefresh();
    const pending = runsApi.getRuns(
      { page: 1, pageSize: RUN_PAGE_SIZE, groupByWork: true },
      { signal: controller.signal },
    );
    listRequest.current = pending;
    try {
      const response = await pending;
      if (controller.signal.aborted) return;
      const firstPage = response?.items || [];
      setRuns(current => silent ? mergeRunGroups(firstPage, current) : firstPage);
      if (!silent) setPage(Number(response?.page || 1));
      setTotalPages(Number(response?.total_pages || 0));
      setError('');
    } catch (loadError) {
      if (loadError?.name !== 'AbortError') setError(loadError.message || tx('s.Runs.1'));
    } finally {
      if (listRequest.current === pending) {
        listRequest.current = null;
        if (!silent) setLoading(false);
      }
      finishRefresh();
      if (listController.current === controller) listController.current = null;
    }
  }, [beginRefresh]);

  const loadMore = useCallback(async () => {
    if (loadMoreController.current || listController.current || loading || page >= totalPages) return;
    const controller = new AbortController();
    loadMoreController.current = controller;
    setLoadingMore(true);
    try {
      const response = await runsApi.getRuns(
        { page: page + 1, pageSize: RUN_PAGE_SIZE, groupByWork: true },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setRuns(current => mergeRunGroups(current, response?.items || []));
      setPage(Number(response?.page || page + 1));
      setTotalPages(Number(response?.total_pages || totalPages));
    } catch (loadError) {
      if (loadError?.name !== 'AbortError') toast.error(loadError.message || tx('s.Runs.2'));
    } finally {
      if (loadMoreController.current === controller) {
        loadMoreController.current = null;
        setLoadingMore(false);
      }
    }
  }, [loading, page, totalPages]);

  useEffect(() => {
    loadFirstPage();
    return () => {
      const controller = listController.current;
      listController.current = null;
      listRequest.current = null;
      controller?.abort();
      loadMoreController.current?.abort();
    };
  }, [loadFirstPage]);

  useVisibleListRefresh(() => loadFirstPage({ silent: true }), surface === 'run');

  useEffect(() => {
    let timer = 0;
    const unsubscribe = eventsApi.subscribeToEvents((event) => {
      if (!RUN_REFRESH_EVENT_TYPES.has(event.type) || timer) return;
      timer = window.setTimeout(() => {
        timer = 0;
        loadFirstPage({ silent: true });
        setDetailReloadToken(value => value + 1);
      }, 250);
    });
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [loadFirstPage]);

  useEffect(() => {
    setSurface(initialSurface(selectedRunId, selectedSessionId));
    setActiveRunId(selectedSessionId ? '' : selectedRunId);
  }, [selectedRunId, selectedSessionId]);

  useEffect(() => {
    if (surface !== 'run' || !activeRunId) {
      setRunDetail(null);
      return undefined;
    }
    const controller = new AbortController();
    let active = true;
    setDetailError('');
    runsApi.getRun(activeRunId, { signal: controller.signal })
      .then(response => {
        if (!active) return;
        setRunDetail(response?.run || null);
        if (!response?.run) setDetailError(tx('s.Runs.3'));
      })
      .catch(detailError => {
        if (active && detailError?.name !== 'AbortError') setDetailError(detailError.message || tx('s.Runs.4'));
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [activeRunId, detailReloadToken, surface]);

  const selectRun = useCallback((id) => {
    setSurface('run');
    setActiveRunId(id);
    setDetailError('');
    navigateTo?.('runs', null, id);
    onMobileSidebarAction?.();
  }, [navigateTo, onMobileSidebarAction]);

  const showAllRuns = () => {
    setSurface('mine');
    setActiveRunId('');
    setRunDetail(null);
    navigateTo?.('runs');
    onOpenRunList?.();
  };

  const openNewProviderSession = useCallback(() => {
    setSurface('new-session');
    setActiveRunId('');
    setRunDetail(null);
  }, []);

  const redirectWorkId = surface === 'run' && runDetail?.id === activeRunId ? runDetail.work_id || '' : '';
  useEffect(() => {
    if (redirectWorkId) navigateTo?.('tasks', redirectWorkId, '', '', { runId: activeRunId, replace: true });
  }, [activeRunId, navigateTo, redirectWorkId]);

  const providerSessionRef = useMemo(() => runProviderSessionRef(runDetail), [runDetail]);
  const hasMore = page < totalPages;
  const selectedWorkId = runDetail?.id === activeRunId
    ? runDetail.work_id
    : runs.find(run => run.id === activeRunId)?.work_id;
  const selectedGroup = runs.find(run => run.work_id === selectedWorkId);

  useEffect(() => {
    const selectedDetail = surface === 'run' && runDetail?.id === activeRunId ? runDetail : null;
    onPageContextChange?.({
      page_id: 'runs',
      project_id: selectedDetail?.project_id || '',
      run_id: surface === 'run' ? activeRunId : '',
      session_id: selectedDetail ? providerSessionRef : selectedSessionId,
      work_id: selectedDetail?.work_id || '',
      interaction_surface: surface !== 'run' ? 'provider-session' : '',
    });
  }, [activeRunId, onPageContextChange, providerSessionRef, runDetail, selectedSessionId, surface]);

  if (surface === 'mine') {
    return (
      <section className="runs-page-shell bg-grid-tech">
        <MySessions navigateTo={navigateTo} onNewSession={openNewProviderSession} />
      </section>
    );
  }

  return (
    <section className="runs-page-shell bg-grid-tech">
      {surface === 'run' ? (
        <RunSidebar
          error={error}
          hasMore={hasMore}
          loading={loading}
          loadingMore={loadingMore}
          refreshing={spinning}
          onLoadMore={loadMore}
          onNewProviderSession={() => {
            openNewProviderSession();
            onMobileSidebarAction?.();
          }}
          onRefresh={() => loadFirstPage()}
          onSelectRun={selectRun}
          runs={runs}
          selectedWorkId={selectedWorkId}
        />
      ) : null}

      {surface === 'compat-session' ? (
        <div className="run-session-surface">
          <Sessions
            autoSelectFirstSession={false}
            keepNewSessionRoute
            navigateTo={navigateTo}
            selectedSessionId={selectedSessionId}
            showEvidence={false}
            showSidebar
          />
        </div>
      ) : surface === 'new-session' ? (
        <div className="run-session-surface">
          <NewProviderSessionNotice onBack={showAllRuns} />
          <Sessions autoSelectFirstSession={false} keepNewSessionRoute navigateTo={navigateTo} showEvidence={false} showSidebar />
        </div>
      ) : !activeRunId ? (
        <div className="run-detail-loading">
          <History size={16} />
          <strong>{!loading && !error && !runs.length ? tx('s.Runs.5') : tx('s.Runs.6')}</strong>
          {onOpenRunList && <button className="btn btn-secondary" onClick={onOpenRunList} type="button">{tx('s.Runs.7')}</button>}
        </div>
      ) : runDetail?.id === activeRunId && !redirectWorkId ? (
        <div className="run-detail-surface">
          <RunContextBar
            key={activeRunId}
            canSwitchRuns={selectedGroup?.run_count !== 1}
            navigateTo={navigateTo}
            onRunChanged={(nextRun) => {
              setRunDetail(nextRun);
              setRuns(current => current.map(run => run.id === nextRun.id ? { ...run, ...nextRun } : run));
              loadFirstPage({ silent: true });
            }}
            run={runDetail}
          />
          <RunDetail navigateTo={navigateTo} run={runDetail} />
          {detailError ? <span role="alert">{detailError}</span> : null}
        </div>
      ) : detailError ? (
        <RunLoadError error={detailError} onBack={showAllRuns} onRetry={() => setDetailReloadToken(value => value + 1)} />
      ) : (
        <div className="run-detail-loading"><TurtleLoader label={tx('s.Runs.8')} /></div>
      )}
    </section>
  );
}

function initialSurface(runId, sessionId) {
  if (sessionId) return 'compat-session';
  return runId ? 'run' : 'mine';
}
