import { lazy, Suspense, useState } from 'react';
import { AlertTriangle, Plus } from 'lucide-react';
import RuntimeHealthStrip from '../components/RuntimeHealthStrip';
import HomeProgress from './command-center/HomeProgress.jsx';
import { AUTOMATION_DRAFT_INTENT, setNavigationIntent } from './navigationIntent.js';
import { inboxCreateDraft, inboxTodoDraft } from './command-center/inboxItemsModel.js';
import { closeInboxSourceAfterCreate } from './command-center/inboxCreateSource.js';
import { attentionTaskCount } from './work/taskListModel.js';
import TaskRequestsSection from './command-center/TaskRequestsSection.jsx';
import TodoSection from './command-center/TodoSection.jsx';
import SessionsSection from './command-center/SessionsSection.jsx';
import OnboardingResumeHint from './onboarding/OnboardingResumeHint.jsx';
import { selectBackendOnline, selectProjects, selectRefreshData, selectWorkSummary, useDataStore } from '../store/dataStore';
import { useI18n } from '../i18n/context.js';
import './Dashboard.css';
import { tx } from '../i18n/tx.js';

// 新建任务弹窗带着富文本编辑器，点了「新建任务」再加载，不进首屏。
const WorkEditorDialog = lazy(() => import('./work/WorkEditorDialog.jsx'));

const WEEKDAYS = [tx('s.Dashboard.1'), tx('s.Dashboard.2'), tx('s.Dashboard.3'), tx('s.Dashboard.4'), tx('s.Dashboard.5'), tx('s.Dashboard.6'), tx('s.Dashboard.7')];
function todayLine(now = new Date()) {
  return `${WEEKDAYS[now.getDay()]} ${String(now.getMonth() + 1).padStart(2, '0')}·${String(now.getDate()).padStart(2, '0')}`;
}

// 首页“待我处理”（personal-agent-experience 10.1）：只回答"现在有什么要我做"。
// 先放 Pi 替你处理了什么、早报和要你拍板的事，接着是最近交付的结果；Pi 在做的压成几行，点进执行记录。
export default function Dashboard({ navigateTo }) {
  const { t } = useI18n();
  const projects = useDataStore(selectProjects);
  const backendOnline = useDataStore(selectBackendOnline);
  const refreshData = useDataStore(selectRefreshData);
  const workSummary = useDataStore(selectWorkSummary);
  const [taskDraft, setTaskDraft] = useState(null);
  // 从待我处理的卡片打开新建任务时记下来源，保存后把原卡关掉（待办记完成，triage issue 记为改了再建）。
  const [taskSource, setTaskSource] = useState(null);

  const createFromInbox = inbox => { setTaskSource(inbox || null); setTaskDraft(inbox ? inboxCreateDraft(inbox) : {}); };
  const counts = workSummary?.counts || {};
  const activeLoops = projects.filter(p => p.loop_status === 'running' || p.auto_run === 1).length;
  const queued = counts.todo || 0;

  return (
    <div className="dashboard-page bg-grid-tech">
      <div className="dashboard-column">
        <header className="dashboard-intro">
          <div className="dashboard-intro-titlegroup">
            <span className="ds-mono-label">{todayLine()}</span>
            <h1>{t('nav.commandCenter')}</h1>
            <p className="dashboard-intro-note">{tx('s.Dashboard.11')}</p>
          </div>
          <button className="btn btn-primary" onClick={() => setTaskDraft({})} type="button">
            <Plus size={14} /> {t('board.newWork')}
          </button>
        </header>

        {!backendOnline && (
          <div className="dashboard-connection-error" role="alert">
            <AlertTriangle size={16} />
            <div><strong>{tx('s.Dashboard.8')}</strong><p>{tx('s.Dashboard.9')}</p></div>
            <button className="btn btn-secondary" onClick={() => refreshData(['projects', 'workSummary'])} type="button">{tx('s.Dashboard.10')}</button>
          </div>
        )}
        <OnboardingResumeHint onOpen={() => navigateTo('onboarding')} />
        <RuntimeHealthStrip backendOnline={backendOnline} navigateTo={navigateTo} />

        <TaskRequestsSection
          pendingTaskCount={backendOnline ? attentionTaskCount(counts) : null}
          navigateTo={navigateTo}
          onCreate={createFromInbox}
        />
        <HomeProgress automations={activeLoops} backendOnline={backendOnline} navigateTo={navigateTo} queued={queued}>
          <TodoSection
            onCreateCron={todo => {
              setNavigationIntent(AUTOMATION_DRAFT_INTENT, inboxTodoDraft(todo));
              navigateTo('automations');
            }}
            onCreateIssue={createFromInbox}
          />
          <SessionsSection navigateTo={navigateTo} />
        </HomeProgress>
      </div>

      {taskDraft ? (
        <Suspense fallback={null}>
        <WorkEditorDialog
          mode="create"
          initialDraft={taskDraft}
          onClose={() => { setTaskDraft(null); setTaskSource(null); }}
          onSaved={async (work) => {
            setTaskDraft(null);
            setTaskSource(null);
            await closeInboxSourceAfterCreate(taskSource, work);
            refreshData(['workSummary']);
            if (work?.id) navigateTo('tasks', work.id);
          }}
          projects={projects}
        />
        </Suspense>
      ) : null}
    </div>
  );
}
