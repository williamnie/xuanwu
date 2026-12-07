import { eventsApi } from '../api/events.js';
import { useRefreshFeedback, useVisibleListRefresh } from '../utils/useVisibleListRefresh.js';
import { useCallback, useEffect, useState } from 'react';
import { selectProjects, selectRefreshData, selectWorkSummary, useDataStore } from '../store/dataStore';
import WorkKanban from './work/WorkKanban.jsx';
import WorkDetail from './WorkDetail.jsx';
import { defaultTaskScope, runningTaskCount } from './work/taskListModel.js';
import TaskList from './work/TaskList.jsx';
import TaskSubviewTabs from './work/TaskSubviewTabs.jsx';
import WorkEditorDialog from './work/WorkEditorDialog.jsx';
import WorkBoardHeader from './work/WorkBoardHeader.jsx';
import './WorkBoard.css';

const WORK_REFRESH_EVENTS = new Set(['issue.created', 'issue.deleted', 'issue.status_changed', 'issue.updated']);
const TASK_VIEW_STORAGE_KEY = 'xuanwu-task-view';

// 任务页：默认看板视图（2026-12-07 用户要求看板优先），列表保留为可切换视图；两者共享搜索、项目筛选和同一套创建/编辑对话框。
export default function WorkBoard({ filterProject: projectId = '', onProjectChange, onSourceChange, onScopeChange, navigateTo, onPageContextChange, selectedHandoffId = '', selectedRunId = '', selectedWorkId = '', taskScope = '', taskSource = '' }) {
  const projects = useDataStore(selectProjects);
  const workSummary = useDataStore(selectWorkSummary);
  const [view, setView] = useState(() => taskScope ? 'list' : readTaskView());
  useEffect(() => { if (taskScope) setView('list'); }, [taskScope]);
  const [query, setQuery] = useState('');
  const [dialog, setDialog] = useState(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const refreshData = useDataStore(selectRefreshData);
  const { spinning, beginRefresh } = useRefreshFeedback();
  const refresh = useCallback(() => {
    setRefreshToken(value => value + 1);
    void refreshData(['workSummary']);
  }, [refreshData]);

  useVisibleListRefresh(refresh, !selectedWorkId);
  useEffect(() => {
    if (selectedWorkId) return;
    let timer = 0;
    const unsubscribe = eventsApi.subscribeToEvents(event => {
      if (timer || document.hidden || !WORK_REFRESH_EVENTS.has(event?.type)) return;
      timer = window.setTimeout(() => {
        timer = 0;
        // 全局 SSE 已重新读取 workSummary，这里只更新当前列表或看板。
        if (!document.hidden) setRefreshToken(value => value + 1);
      }, 500);
    });
    return () => { window.clearTimeout(timer); unsubscribe(); };
  }, [selectedWorkId]);

  useEffect(() => {
    if (selectedWorkId) return;
    onPageContextChange?.({ page_id: 'tasks', project_id: projectId });
  }, [onPageContextChange, projectId, selectedWorkId]);

  const changeView = (next) => {
    setView(next);
    if (next === 'board' && taskScope) onScopeChange?.('');
    try { localStorage.setItem(TASK_VIEW_STORAGE_KEY, next); } catch { /* 仅为个人偏好，存储不可用时忽略。 */ }
  };

  if (selectedWorkId) {
    return (
      <WorkDetail
        navigateTo={navigateTo}
        onPageContextChange={onPageContextChange}
        onWorkChanged={refresh}
        projects={projects}
        selectedHandoffId={selectedHandoffId}
        selectedRunId={selectedRunId}
        workId={selectedWorkId}
      />
    );
  }

  const counts = projectId
    ? workSummary.project_counts?.find(item => item.project_id === projectId)?.counts || {}
    : workSummary.counts || {};
  const scope = taskScope || defaultTaskScope(counts, Boolean(taskSource || query.trim()));

  return (
    <section className={`work-board-page bg-grid-tech is-${view}`}>
      <TaskSubviewTabs active="tasks" navigateTo={navigateTo} />
      <WorkBoardHeader
        onShowRunning={scope === 'running' && view === 'list' ? null : () => onScopeChange?.('running')}
        runningCount={Number(runningTaskCount(counts)) || 0}
        onCreate={() => setDialog({ mode: 'create' })}
        onProjectChange={onProjectChange}
        onSourceChange={onSourceChange}
        onQueryChange={setQuery}
        onRefresh={refresh}
        refreshing={spinning}
        onViewChange={changeView}
        projectId={projectId}
        projects={projects}
        query={query}
        view={view}
        source={taskSource}
      />
      {view === 'list' ? (
        <div className="work-list-scroll">
          <TaskList
            key={`${projectId}:${taskSource}:${scope}:${query}`}
            beginRefresh={beginRefresh}
            counts={taskSource ? {} : counts}
            navigateTo={navigateTo}
            onCreate={() => setDialog({ mode: 'create' })}
            onEdit={work => setDialog({ mode: 'edit', work })}
            onScopeChange={onScopeChange}
            projectId={projectId}
            projects={projects}
            query={query}
            refreshToken={refreshToken}
            scope={scope}
            source={taskSource}
          />
        </div>
      ) : (
        <WorkKanban
          key={`${projectId}:${taskSource}:${query}`}
          beginRefresh={beginRefresh}
          navigateTo={navigateTo}
          onEdit={work => setDialog({ mode: 'edit', work })}
          projectId={projectId}
          query={query}
          refreshToken={refreshToken}
          source={taskSource}
        />
      )}
      {dialog ? (
        <WorkEditorDialog
          initialProject={dialog.mode === 'create' ? projectId : undefined}
          mode={dialog.mode}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            refresh();
          }}
          projects={projects}
          work={dialog.work}
        />
      ) : null}
    </section>
  );
}

function readTaskView() {
  try {
    return localStorage.getItem(TASK_VIEW_STORAGE_KEY) === 'list' ? 'list' : 'board';
  } catch {
    return 'board';
  }
}
