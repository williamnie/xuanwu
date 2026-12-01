import { useCallback, useEffect, useState } from 'react';
import { circleApi } from '../../api/circle.js';
import { projectProfilesApi } from '../../api/projectProfiles.js';
import { message } from '../../store/toastStore.js';
import ProjectIntro from './ProjectIntro.jsx';
import { batchLine } from './circleModel.js';
import './Circle.css';
import { tx } from '../../i18n/tx.js';

const BATCH_POLL_MS = 3000;

// 圈子 · 项目：一次写好所有项目的介绍，之后挑着看、点头或改一句。
export default function CircleProjectsPanel() {
  const [state, setState] = useState({ loading: true, projects: [], needing: 0, batch: null, error: '' });
  const [currentId, setCurrentId] = useState('');
  const [busy, setBusy] = useState('');
  const load = useCallback(async () => {
    try {
      const data = await circleApi.projects();
      setState({ loading: false, projects: data.projects || [], needing: data.needing_profile || 0, batch: data.batch || null, error: '' });
    } catch (error) {
      setState(current => ({ ...current, loading: false, error: error.message || tx('s.circle.CircleProjectsPanel.1') }));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!state.batch?.running) return undefined;
    const timer = setTimeout(load, BATCH_POLL_MS);
    return () => clearTimeout(timer);
  }, [load, state.batch]);

  const run = async (kind, action, success) => {
    if (busy) return;
    setBusy(kind);
    try {
      await action();
      if (success) message.success(success);
      await load();
    } catch (error) {
      message.error(error.message || tx('s.circle.CircleProjectsPanel.2'));
    } finally {
      setBusy('');
    }
  };
  return <CircleProjectsView busy={busy} currentId={currentId} onSelect={setCurrentId} run={run} state={state} />;
}

export function CircleProjectsView({ busy = '', currentId, onSelect, run = () => {}, state }) {
  const projects = state.projects;
  const current = projects.find(project => project.project_id === currentId) || projects[0];
  const banner = batchLine(state.batch, state.needing);
  if (state.loading && projects.length === 0) return <p className="circle-note">{tx('s.circle.CircleProjectsPanel.3')}</p>;
  if (state.error) return <p className="circle-note" role="alert">{state.error}</p>;
  if (projects.length === 0) return <p className="circle-note">{tx('s.circle.CircleProjectsPanel.4')}</p>;
  return (
    <div className="circle-panel">
      {banner ? (
        <div className="circle-banner" role="status">
          <span>{banner}</span>
          {!state.batch?.running ? <button className="btn btn-primary" disabled={Boolean(busy)} onClick={() => run('batch', () => circleApi.draftAll())} type="button">{tx('s.circle.CircleProjectsPanel.5')}</button> : null}
        </div>
      ) : null}
      <div className="circle-split">
        <nav aria-label={tx('s.circle.CircleProjectsPanel.6')} className="circle-list">
          {projects.map(project => (
            <button aria-current={project === current ? 'true' : undefined} className={`circle-list-item${project === current ? ' active' : ''}`} key={project.project_id} onClick={() => onSelect(project.project_id)} type="button">
              <strong>{project.name}</strong>
              <small>{String(project.fields?.summary?.value || '').trim() || (project.drafted_at ? tx('s.circle.CircleProjectsPanel.7') : tx('s.circle.CircleProjectsPanel.8'))}</small>
              {project.guessed?.length ? <em>{project.guessed.length} {tx('s.circle.CircleProjectsPanel.9')}</em> : null}
            </button>
          ))}
        </nav>
        {current ? (
          <ProjectIntro
            busy={busy}
            key={current.project_id}
            onConfirmAll={() => run('confirm', () => circleApi.confirmGuesses(current.project_id), tx('s.circle.CircleProjectsPanel.10'))}
            onEdit={(changes, unchanged) => run('edit', async () => {
              for (const change of changes) await projectProfilesApi.edit(current.project_id, change.id, change.value);
              for (const id of unchanged) await projectProfilesApi.confirm(current.project_id, id);
            }, tx('s.circle.CircleProjectsPanel.11'))}
            onRedraft={() => run('draft', () => projectProfilesApi.draft(current.project_id), tx('s.circle.CircleProjectsPanel.12'))}
            onSuggestion={(field, action) => run('suggestion', () => projectProfilesApi.suggestion(current.project_id, field, action))}
            project={current}
          />
        ) : null}
      </div>
    </div>
  );
}
