import { useCallback, useEffect, useState } from 'react';
import { circleApi } from '../../api/circle.js';
import { projectProfilesApi } from '../../api/projectProfiles.js';
import { message } from '../../store/toastStore.js';
import ProjectIntro from './ProjectIntro.jsx';
import { batchLine } from './circleModel.js';
import './Circle.css';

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
      setState(current => ({ ...current, loading: false, error: error.message || '读不到项目' }));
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
      message.error(error.message || '没做成');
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
  if (state.loading && projects.length === 0) return <p className="circle-note">正在读项目…</p>;
  if (state.error) return <p className="circle-note" role="alert">{state.error}</p>;
  if (projects.length === 0) return <p className="circle-note">还没有项目。上手时我会从 Codex / Claude 里找；也可以在 设置 · 项目 里添加。</p>;
  return (
    <div className="circle-panel">
      {banner ? (
        <div className="circle-banner" role="status">
          <span>{banner}</span>
          {!state.batch?.running ? <button className="btn btn-primary" disabled={Boolean(busy)} onClick={() => run('batch', () => circleApi.draftAll())} type="button">一次写好</button> : null}
        </div>
      ) : null}
      <div className="circle-split">
        <nav aria-label="项目" className="circle-list">
          {projects.map(project => (
            <button aria-current={project === current ? 'true' : undefined} className={`circle-list-item${project === current ? ' active' : ''}`} key={project.project_id} onClick={() => onSelect(project.project_id)} type="button">
              <strong>{project.name}</strong>
              <small>{String(project.fields?.summary?.value || '').trim() || (project.drafted_at ? '说不清是做什么的' : '还没有介绍')}</small>
              {project.guessed?.length ? <em>{project.guessed.length} 处猜的</em> : null}
            </button>
          ))}
        </nav>
        {current ? (
          <ProjectIntro
            busy={busy}
            key={current.project_id}
            onConfirmAll={() => run('confirm', () => circleApi.confirmGuesses(current.project_id), '记下了，都按这个来')}
            onEdit={(changes, unchanged) => run('edit', async () => {
              for (const change of changes) await projectProfilesApi.edit(current.project_id, change.id, change.value);
              for (const id of unchanged) await projectProfilesApi.confirm(current.project_id, id);
            }, '改好了，以后我只会提建议，不会覆盖')}
            onRedraft={() => run('draft', () => projectProfilesApi.draft(current.project_id), '重新整理好了')}
            onSuggestion={(field, action) => run('suggestion', () => projectProfilesApi.suggestion(current.project_id, field, action))}
            project={current}
          />
        ) : null}
      </div>
    </div>
  );
}
