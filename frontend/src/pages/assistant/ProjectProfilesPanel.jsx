import { Check, FolderPlus, Pencil, Sparkles, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { projectProfilesApi } from '../../api/projectProfiles.js';
import { PanelLoader } from '../../components/TurtleLoader';
import { selectProjects, useDataStore } from '../../store/dataStore';
import { message } from '../../store/toastStore';
import { formatDateTime } from '../../utils/appTime.js';
import { projectOptionLabel } from '../../utils/projectOptionLabel.js';
import { useProjectNodes } from '../../store/useProjectNodes.js';
import {
  CONFIDENCE_LABELS, evidenceText, fieldStatus, inputToValue, isEmpty, pendingCount, PROFILE_FIELDS, valueLines, valueToInput,
} from './projectProfileModel.js';
import '../PiMemoryPanel.css';

// TD-10：助理 · 项目名片。Pi 起草（每个字段带证据和把握），你确认或改；改过的字段 Pi 之后只能提建议。
export default function ProjectProfilesPanel({ navigateTo }) {
  const projects = useDataStore(selectProjects);
  const [projectId, setProjectId] = useState('');
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [editing, setEditing] = useState({});
  const [repos, setRepos] = useState([]);
  const current = projectId || projects[0]?.id || '';

  const load = useCallback(async id => {
    if (!id) return;
    setLoading(true);
    try {
      setProfile((await projectProfilesApi.get(id))?.profile || null);
    } catch (error) {
      message.error(error.message || '读取名片失败');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { setEditing({}); void load(current); }, [current, load]);
  useEffect(() => { projectProfilesApi.discoveredRepos().then(data => setRepos(data?.repos || [])).catch(() => setRepos([])); }, []);

  const run = async (key, action, success) => {
    setBusy(key);
    try {
      const result = await action();
      setProfile(result?.profile || null);
      if (success) message.success(typeof success === 'function' ? success(result) : success);
      return result;
    } catch (error) {
      message.error(error.message || '操作失败');
      return null;
    } finally {
      setBusy('');
    }
  };
  const draft = () => run('draft', () => projectProfilesApi.draft(current), result => (
    result?.changed?.length ? `Pi 更新了 ${result.changed.length} 个字段` : '没有新的内容'
  ));
  const save = async field => {
    const ok = await run(`${field.id}:save`, () => projectProfilesApi.edit(current, field.id, inputToValue(field.kind, editing[field.id])), '已保存，Pi 之后不会覆盖它');
    if (ok) setEditing(state => { const next = { ...state }; delete next[field.id]; return next; });
  };
  return (
    <ProjectProfilesView
      busy={busy}
      currentId={current}
      editing={editing}
      loading={loading}
      onCancelEdit={id => setEditing(state => { const next = { ...state }; delete next[id]; return next; })}
      onConfirm={field => run(`${field.id}:confirm`, () => projectProfilesApi.confirm(current, field.id), '已确认')}
      onDraft={draft}
      onEdit={(field, text) => setEditing(state => ({ ...state, [field.id]: text }))}
      onOpenProjects={() => navigateTo?.('settings', null, '', '', { settingsSection: 'general' })}
      onProjectChange={setProjectId}
      onSave={save}
      onSuggestion={(field, action) => run(`${field.id}:${action}`, () => projectProfilesApi.suggestion(current, field.id, action), action === 'accept' ? '已采用' : '已忽略')}
      profile={profile}
      projects={projects}
      repos={repos}
    />
  );
}

export function ProjectProfilesView({
  busy = '', currentId, editing = {}, loading = false, onCancelEdit, onConfirm, onDraft, onEdit, onOpenProjects, onProjectChange,
  onSave, onSuggestion, profile, projects = [], repos = [],
}) {
  const locked = Boolean(busy);
  const nodesById = useProjectNodes();
  return (
    <section className="pi-memory-panel e2b-terminal-window" aria-busy={loading || busy === 'draft'}>
      <header className="e2b-window-header">
        <span aria-hidden="true" className="e2b-window-dots"><span className="e2b-dot" /><span className="e2b-dot" /><span className="e2b-dot" /></span>
        <div className="e2b-window-title"><span className="e2b-window-tag">PROJECT_PROFILE</span></div>
        <div className="e2b-window-meta"><span className="e2b-meta-code font-mono">{profile ? `${pendingCount(profile)} TO REVIEW · REV ${profile.revision}` : '—'}</span></div>
      </header>
      <div className="pi-memory-panel__body">
        <p className="pi-memory-panel__description">
          分拣和派活靠名片认出"同事说的是哪个项目"。Pi 从仓库、记忆、导入的 Codex 记忆和消息里起草，每个字段写明依据；
          你确认或改过的字段会锁定，Pi 之后只能提建议。
        </p>
        {projects.length === 0 ? <p className="pi-memory-empty">还没有项目。先在 设置 · 项目 里添加。</p> : (
          <div className="pi-memory-filter-row">
            <label className="pi-memory-select">
              <span className="pi-memory-label">PROJECT</span>
              <select className="form-control" onChange={event => onProjectChange?.(event.target.value)} value={currentId}>
                {projects.map(project => <option key={project.id} value={project.id}>{projectOptionLabel(project, nodesById)}</option>)}
              </select>
            </label>
            <button className="btn btn-primary" disabled={locked || !currentId} onClick={onDraft} type="button">
              <Sparkles size={14} />{busy === 'draft' ? 'Pi 正在整理…' : profile?.drafted_at ? '让 Pi 重新起草' : '让 Pi 起草'}
            </button>
          </div>
        )}
        {profile?.drafted_at ? (
          <p className="pi-memory-muted">
            上次起草 {formatDateTime(profile.drafted_at)}{profile.draft_model ? ` · ${profile.draft_model}` : ''}
            {profile.draft_notes?.length ? ` · ${profile.draft_notes.join('；')}` : ''}
          </p>
        ) : null}
        {loading && !profile ? <PanelLoader label="正在读取名片…" /> : null}
        {profile ? (
          <div className="pi-memory-list">
            {PROFILE_FIELDS.map(field => (
              <ProfileField
                busy={busy}
                editText={editing[field.id]}
                field={field}
                key={field.id}
                onCancelEdit={onCancelEdit}
                onConfirm={onConfirm}
                onEdit={onEdit}
                onSave={onSave}
                onSuggestion={onSuggestion}
                state={profile.fields?.[field.id]}
              />
            ))}
          </div>
        ) : null}
        {repos.length ? <DiscoveredRepos onOpenProjects={onOpenProjects} repos={repos} /> : null}
      </div>
    </section>
  );
}

function ProfileField({ busy, editText, field, onCancelEdit, onConfirm, onEdit, onSave, onSuggestion, state }) {
  const status = fieldStatus(state);
  const lines = valueLines(field.kind, state?.value);
  const editingNow = typeof editText === 'string';
  const locked = Boolean(busy);
  const suggestion = state?.suggestion;
  return (
    <article className="pi-memory-card" data-field={field.id}>
      <header className="pi-memory-card__head">
        <span className="pi-memory-label">{field.label}</span>
        <span className="pi-memory-pill" data-tone={status.tone}>{status.label}</span>
        {state && !isEmpty(state.value) && !state.confirmed ? <span className="pi-memory-pill">{CONFIDENCE_LABELS[state.confidence] || state.confidence}</span> : null}
        <span className="pi-memory-card__scope">{field.hint}</span>
      </header>
      {editingNow ? (
        <textarea
          aria-label={field.label}
          className="form-control pi-memory-card__content"
          onChange={event => onEdit?.(field, event.target.value)}
          rows={field.kind === 'text' ? 2 : 4}
          value={editText}
        />
      ) : lines.length ? (
        <p className="pi-memory-card__text">{lines.join('\n')}</p>
      ) : <p className="pi-memory-muted">还没有内容。</p>}
      {state?.evidence?.length && !editingNow ? (
        <dl className="pi-memory-card__facts"><div><dt>依据</dt><dd>{evidenceText(state.evidence)}</dd></div></dl>
      ) : null}
      {suggestion ? (
        <div className="pi-memory-notice">
          <span>Pi 建议改为：{valueLines(field.kind, suggestion.value).join('；')}{suggestion.evidence?.length ? `（依据 ${evidenceText(suggestion.evidence)}）` : ''}</span>
        </div>
      ) : null}
      <div className="pi-memory-card__actions">
        {editingNow ? (
          <>
            <button className="btn btn-secondary" data-action="save" disabled={locked} onClick={() => onSave?.(field)} type="button"><Check size={14} />{busy === `${field.id}:save` ? '保存中…' : '保存'}</button>
            <button className="btn btn-secondary" data-action="cancel" disabled={locked} onClick={() => onCancelEdit?.(field.id)} type="button"><X size={14} />取消</button>
          </>
        ) : (
          <>
            {state && !state.confirmed && !isEmpty(state.value) ? (
              <button className="btn btn-secondary" data-action="confirm" disabled={locked} onClick={() => onConfirm?.(field)} type="button"><Check size={14} />没问题</button>
            ) : null}
            <button className="btn btn-secondary" data-action="edit" disabled={locked} onClick={() => onEdit?.(field, valueToInput(field.kind, state?.value))} type="button"><Pencil size={14} />改</button>
            {suggestion ? (
              <>
                <button className="btn btn-secondary" data-action="accept" disabled={locked} onClick={() => onSuggestion?.(field, 'accept')} type="button"><Check size={14} />采用建议</button>
                <button className="btn btn-secondary" data-action="dismiss" disabled={locked} onClick={() => onSuggestion?.(field, 'dismiss')} type="button"><X size={14} />忽略建议</button>
              </>
            ) : null}
          </>
        )}
      </div>
    </article>
  );
}

function DiscoveredRepos({ onOpenProjects, repos }) {
  return (
    <section className="pi-memory-import" aria-label="还没加入玄武的仓库">
      <header className="pi-memory-import__head">
        <span className="pi-memory-label">DISCOVERED · {repos.length}</span>
        <span className="pi-memory-muted">导入的 Codex / Claude Code 记忆里出现过、但还没加入玄武的仓库</span>
        <button className="btn btn-secondary" onClick={onOpenProjects} type="button"><FolderPlus size={14} />去添加项目</button>
      </header>
      <ul className="pi-memory-import__list">
        {repos.map(repo => (
          <li className="pi-memory-candidate" key={repo.path}>
            <div className="pi-memory-candidate__head">
              <span className="pi-memory-pill">{repo.name}</span>
              <span className="pi-memory-card__path">{repo.path}</span>
              <span className="pi-memory-muted">{repo.candidates} 条记忆</span>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
