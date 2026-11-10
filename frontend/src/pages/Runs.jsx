import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { History } from 'lucide-react';
import { eventsApi } from '../api/events.js';
import { runsApi } from '../api/runs.js';
import TurtleLoader from '../components/TurtleLoader';
import { message as toast } from '../store/toastStore';
import Sessions from './Sessions.jsx';
import RunContextBar from './runs/RunContextBar.jsx';
import RunDetail from './runs/RunDetail.jsx';
import { NewProviderSessionNotice, RunLoadError } from './runs/RunDetailPrimitives.jsx';
import RunSidebar from './runs/RunSidebar.jsx';
import {
  RUN_REFRESH_EVENT_TYPES,
  mergeRunGroups,
  runProviderSessionRef,
} from './runs/runPageModel.js';
import './runs/Runs.css';

const RUN_PAGE_SIZE = 30;
// SSE 是主通道；轮询只兜底补偿漏掉的事件，页面在后台时不查。
const RUN_RECONCILE_INTERVAL_MS = 30_000;

export default function Runs({ navigateTo, onMobileSidebarAction, onOpenRunList, onPageContextChange, selectedRunId = '', selectedSessionId = '' }) {
  const [runs, setRuns] = useState([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [surface, setSurface] = useState(selectedSessionId ? 'compat-session' : 'run');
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
    setRefreshing(true);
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
      if (loadError?.name !== 'AbortError') setError(loadError.message || '加载执行记录失败');
    } finally {
      if (listRequest.current === pending) {
        listRequest.current = null;
        setRefreshing(false);
        if (!silent) setLoading(false);
      }
      if (listController.current === controller) listController.current = null;
    }
  }, []);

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
      if (loadError?.name !== 'AbortError') toast.error(loadError.message || '继续加载执行记录失败');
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

  useEffect(() => {
    let stopped = false;
    let timer = 0;
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(async () => {
        if (!document.hidden) await loadFirstPage({ silent: true });
        if (!stopped) schedule();
      }, RUN_RECONCILE_INTERVAL_MS);
    };
    // 回到前台立刻补一次，再重新计时。
    const onVisibilityChange = () => {
      if (document.hidden) return;
      loadFirstPage({ silent: true });
      schedule();
    };
    schedule();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [loadFirstPage]);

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
    if (selectedSessionId) {
      setSurface('compat-session');
      setActiveRunId('');
      return;
    }
    setSurface('run');
    setActiveRunId(selectedRunId);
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
        if (!response?.run) setDetailError('找不到这条执行记录');
      })
      .catch(detailError => {
        if (active && detailError?.name !== 'AbortError') setDetailError(detailError.message || '读取执行详情失败');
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
    setSurface('run');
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

  return (
    <section className="runs-page-shell bg-grid-tech">
      {surface === 'run' ? (
        <RunSidebar
          error={error}
          hasMore={hasMore}
          loading={loading}
          loadingMore={loadingMore}
          refreshing={refreshing}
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
          <strong>{!loading && !error && !runs.length ? '暂无执行记录' : '从左侧列表选择任务查看执行详情'}</strong>
          {onOpenRunList && <button className="btn btn-secondary" onClick={onOpenRunList} type="button">打开执行记录列表</button>}
        </div>
      ) : runDetail?.id === activeRunId ? (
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
        <div className="run-detail-loading"><TurtleLoader label="正在读取执行详情…" /></div>
      )}
    </section>
  );
}
