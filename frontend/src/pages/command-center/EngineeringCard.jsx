import { isManualWork } from '../workBoardModel.js';
import { useState } from 'react';
import { ArrowRight, FolderInput, Play, X } from 'lucide-react';
import { workApi } from '../../api/work.js';
import { selectProjects, useDataStore } from '../../store/dataStore';
import { message } from '../../store/toastStore.js';
import { projectOptionLabel } from '../../utils/projectOptionLabel.js';
import { useProjectNodes } from '../../store/useProjectNodes.js';
import { ENGINEERING_ACTIONS, engineeringSuccess, engineeringView } from './engineeringCardModel.js';
import './InboxItemCard.css';
import { tx } from '../../i18n/tx.js';

const ICONS = { start: Play, open: ArrowRight, project: FolderInput, cancel: X };

// 工程活：Pi 已经建好 triage issue（没排队），你说"开始"才进执行队列（spec 5.8.1：重复卡片操作统一 secondary）。
export default function EngineeringCard({ inbox, navigateTo, onHandled }) {
  const projects = useDataStore(selectProjects);
  const nodesById = useProjectNodes();
  const [busy, setBusy] = useState('');
  const [picking, setPicking] = useState(false);
  const [projectId, setProjectId] = useState(inbox.project_id);
  const view = engineeringView(inbox);
  const actions = isManualWork(inbox) ? ENGINEERING_ACTIONS.filter(action => action.id !== 'start') : ENGINEERING_ACTIONS;

  const run = async (action, call, label) => {
    if (busy) return;
    setBusy(action);
    try {
      await call();
      message.success(engineeringSuccess(action, label));
      setPicking(false);
      await onHandled?.();
    } catch (error) {
      message.error(error?.message || tx('s.command-center.EngineeringCard.1'));
    } finally {
      setBusy('');
    }
  };
  const select = action => {
    if (action === 'open') return navigateTo('tasks', inbox.work_id || `xw:work:issues:${inbox.issue_id}`);
    if (action === 'project') return setPicking(value => !value);
    if (action === 'start') return run('start', () => workApi.enqueueIssue(inbox.issue_id));
    return run('cancel', () => workApi.cancelIssue(inbox.issue_id));
  };
  const moveProject = () => {
    const target = projects.find(project => project.id === projectId);
    return run('project', () => workApi.updateIssue(inbox.issue_id, { project_id: projectId }), target?.name || projectId);
  };

  return (
    <article className="ds-request-card inbox-item-card" data-kind="engineering" data-tone="warning">
      <span className="dot" />
      <div className="inbox-item-content">
        <div className="kind">{view.label}{view.project ? <span className="inbox-item-project"> · {view.project}</span> : null}</div>
        <div className="title">{inbox.title}</div>
        {inbox.quote ? <blockquote className="inbox-item-quote">{inbox.quote}</blockquote> : null}
        <div className="inbox-item-did">{view.did}</div>
        {inbox.working ? <div className="detail">{inbox.working}</div> : null}
        {view.why ? <div className="detail">{view.why}</div> : null}
        {picking ? (
          <div className="inbox-item-confirm" role="group" aria-label={tx('s.command-center.EngineeringCard.2')}>
            <select aria-label={tx('s.command-center.EngineeringCard.3')} className="form-control" onChange={event => setProjectId(event.target.value)} value={projectId}>
              {projects.map(project => <option key={project.id} value={project.id}>{projectOptionLabel(project, nodesById, project.name || project.id)}</option>)}
            </select>
            <div>
              <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => setPicking(false)} type="button">{tx('s.command-center.EngineeringCard.4')}</button>
              <button className="btn btn-secondary" disabled={Boolean(busy) || projectId === inbox.project_id} onClick={moveProject} type="button">{tx('s.command-center.EngineeringCard.5')}</button>
            </div>
          </div>
        ) : null}
      </div>
      <div className="actions">
        {actions.map(action => {
          const Icon = ICONS[action.id];
          return (
            <button className="btn btn-secondary" data-action={action.id} disabled={Boolean(busy)} key={action.id} onClick={() => select(action.id)} type="button">
              <Icon size={13} />{busy === action.id ? tx('s.command-center.EngineeringCard.6') : action.label}
            </button>
          );
        })}
      </div>
    </article>
  );
}
