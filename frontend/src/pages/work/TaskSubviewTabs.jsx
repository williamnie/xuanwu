import { selectAutomations, useDataStore } from '../../store/dataStore';
import './TaskSubviewTabs.css';
import { tx } from '../../i18n/tx.js';

// 任务页顶部子视图：任务 | 我的会话 | 定时任务。仍使用各自现有路由（tasks / runs / automations），深链不变。
// 「我的会话」是你自己在电脑上开的 Codex / Claude 会话和在玄武里开的编程会话，不是玄武派的活（2026-12-07）。
export default function TaskSubviewTabs({ active, navigateTo }) {
  const automations = useDataStore(selectAutomations);
  const activeAutomations = automations.filter(item => item.status === 'active').length;
  return (
    <nav aria-label={tx('s.work.TaskSubviewTabs.1')} className="task-subview-tabs">
      <button aria-current={active === 'tasks' ? 'page' : undefined} onClick={() => navigateTo('tasks')} type="button">{tx('s.work.TaskSubviewTabs.2')}</button>
      <button aria-current={active === 'sessions' ? 'page' : undefined} onClick={() => navigateTo('runs')} type="button">{tx('s.work.TaskSubviewTabs.4')}</button>
      <button aria-current={active === 'automations' ? 'page' : undefined} onClick={() => navigateTo('automations')} type="button">{tx('s.work.TaskSubviewTabs.3')}{automations.length ? <span>{activeAutomations || automations.length}</span> : null}
      </button>
    </nav>
  );
}
