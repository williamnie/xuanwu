import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { workApi } from '../../api/work.js';
import { selectProjects, selectWorkSummary, useDataStore } from '../../store/dataStore';
import { message } from '../../store/toastStore.js';
import { groupWorksByStatus, laneScrollDecision, WORK_BOARD_STATUSES } from '../workBoardModel.js';
import { useI18n } from '../../i18n/context.js';
import { useWorkPageRead } from './workPageReads.js';
import { appendWorkPage, normalizeLanePage, refreshWorkPage } from './workKanbanModel.js';

const OPERATIONAL_STATUSES = ['triage', 'todo', 'in_progress', 'needs_user', 'failed'];
const HISTORY_STATUSES = ['done', 'cancelled'];
const PAGE_SIZE = 20;

export default function useWorkKanbanData({ beginRefresh, projectId, query, refreshToken, source }) {
  const { t } = useI18n();
  const projects = useDataStore(selectProjects);
  const workSummary = useDataStore(selectWorkSummary);
  const [lanes, setLanes] = useState({});
  const lanesRef = useRef({});
  const [loading, setLoading] = useState(true);
  const [loadingMoreStatus, setLoadingMoreStatus] = useState('');
  const [error, setError] = useState('');
  const runRead = useWorkPageRead();
  const filters = useMemo(() => ({ projectId, query: query.trim(), source }), [projectId, query, source]);
  const laneScrollArmed = useRef(new Map());
  const updateLanes = useCallback(patch => {
    lanesRef.current = { ...lanesRef.current, ...patch };
    setLanes(lanesRef.current);
  }, []);

  const refresh = useCallback(() => {
    const finish = beginRefresh?.();
    return runRead('refresh', async signal => {
      const current = lanesRef.current;
      const statuses = [...OPERATIONAL_STATUSES, ...HISTORY_STATUSES.filter(status => current[status]?.loadState === 'loaded')];
      try {
        const snapshot = await workApi.getWorkBoard({ ...filters, statuses }, { signal });
        if (signal.aborted) return;
        const next = {};
        const freshById = new Map();
        for (const status of statuses) {
          const lane = snapshot?.lanes?.[status];
          next[status] = refreshWorkPage(current[status], lane, snapshot?.page_size || PAGE_SIZE);
          for (const work of lane?.items || []) freshById.set(work.id, work.status);
        }
        // 新快照已明确换列的卡片，从旧列的保留尾页移除。
        for (const lane of Object.values(next)) lane.items = lane.items.filter(work => !freshById.has(work.id) || freshById.get(work.id) === work.status);
        updateLanes(next);
        setError('');
      } catch (loadError) {
        if (!signal.aborted && !current[OPERATIONAL_STATUSES[0]]) setError(loadError.message || t('board.loadFailed'));
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }).finally(finish);
  }, [beginRefresh, filters, runRead, t, updateLanes]);

  useEffect(() => { void refresh(); }, [refresh, refreshToken]);

  const loadLane = useCallback((status, more) => runRead(`lane:${status}`, async signal => {
    const current = lanesRef.current[status];
    if (more ? !current?.hasMore : !HISTORY_STATUSES.includes(status) || current?.loadState === 'loaded') return;
    if (more) setLoadingMoreStatus(status);
    else updateLanes({ [status]: { ...current, loadState: 'loading' } });
    try {
      const pageSize = current?.pageSize || PAGE_SIZE;
      const response = await workApi.getWorks({
        ...filters, statuses: [status], pageSize,
        ...(more ? { cursor: current.nextCursor, page: current.nextCursor ? 1 : current.page + 1 } : {}),
      }, { signal });
      if (!signal.aborted) updateLanes({ [status]: more ? appendWorkPage(current, response) : refreshWorkPage(null, response, pageSize) });
    } catch (loadError) {
      if (signal.aborted) return;
      if (!more) updateLanes({ [status]: { ...current, loadState: 'error' } });
      message.error(loadError.message || t(more ? 'board.loadMoreFailed' : 'board.loadFailed'));
    } finally {
      if (more && !signal.aborted) setLoadingMoreStatus('');
    }
  }), [filters, runRead, t, updateLanes]);

  const loadMore = useCallback(status => loadLane(status, true), [loadLane]);
  const loadHistory = useCallback(status => loadLane(status, false), [loadLane]);
  useEffect(() => {
    if (filters.query) HISTORY_STATUSES.forEach(status => void loadHistory(status));
  }, [filters.query, loadHistory]);

  const handleColumnScroll = useCallback((event, status) => {
    const target = event.currentTarget;
    const decision = laneScrollDecision({
      armed: laneScrollArmed.current.get(status) !== false,
      clientHeight: target.clientHeight,
      scrollHeight: target.scrollHeight,
      scrollTop: target.scrollTop,
    });
    laneScrollArmed.current.set(status, decision.armed);
    if (decision.load) void loadMore(status);
  }, [loadMore]);

  const projectNames = useMemo(() => new Map(projects.map(project => [project.id, project.name])), [projects]);
  const works = useMemo(() => {
    const byId = new Map();
    for (const status of WORK_BOARD_STATUSES) {
      for (const work of lanes[status]?.items || []) byId.set(work.id, work);
    }
    return [...byId.values()];
  }, [lanes]);
  const groupedWorks = useMemo(() => groupWorksByStatus(works), [works]);
  const lanePages = { ...lanes };
  const counts = projectId ? workSummary.project_counts?.find(project => project.project_id === projectId)?.counts : workSummary.counts;
  for (const status of HISTORY_STATUSES) {
    lanePages[status] ??= normalizeLanePage({ total: source || filters.query ? undefined : counts?.[status] }, PAGE_SIZE, 'not_loaded');
  }
  return { works, error, loading, lanePages, loadingMoreStatus, loadMore, loadHistory, handleColumnScroll, projectNames, groupedWorks, refresh };
}
