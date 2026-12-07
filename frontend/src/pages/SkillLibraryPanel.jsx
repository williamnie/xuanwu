import { projectOptionLabel } from '../utils/projectOptionLabel.js';
import { useProjectNodes } from '../store/useProjectNodes.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BookOpen, Check, Download, LoaderCircle, Plus, RefreshCw, ShieldCheck } from 'lucide-react';
import { skillLibraryApi } from '../api/skillLibrary.js';
import { projectsApi } from '../api/projects.js';
import SkillLocalImportPanel from './skills/SkillLocalImportPanel.jsx';
import { SKILL_SECTIONS, splitSkillsByKind } from './skills/skillSectionsModel.js';
import './SkillLibraryPanel.css';
import { getAppLocale, withAppTimeZone } from '../utils/appTime.js';
import { tx } from '../i18n/tx.js';

const EMPTY = { installed: [], discovered: [], diagnostics: [] };
const OPERATIONS = { enable: tx('s.SkillLibraryPanel.1'), disable: tx('s.SkillLibraryPanel.2'), update: tx('s.SkillLibraryPanel.3'), rollback: tx('s.SkillLibraryPanel.4'), uninstall: tx('s.SkillLibraryPanel.5') };
const SOURCE_LABELS = { git: tx('s.SkillLibraryPanel.6'), local: tx('s.SkillLibraryPanel.7'), inline: tx('s.SkillLibraryPanel.8') };

export default function SkillLibraryPanel() {
  const nodesById = useProjectNodes();
  const [library, setLibrary] = useState(EMPTY);
  const [projects, setProjects] = useState([]);
  const [projectId, setProjectId] = useState('');
  const [query, setQuery] = useState('');
  const [selectedKey, setSelectedKey] = useState('');
  const [detail, setDetail] = useState(null);
  const [installing, setInstalling] = useState(false);
  const [busy, setBusy] = useState('');
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const sequence = useRef(0);
  const detailSequence = useRef(0);

  const load = useCallback(async ({ silent = false } = {}) => {
    const current = ++sequence.current;
    if (!silent) setLoading(true);
    try {
      const result = await skillLibraryApi.list(projectId);
      if (current === sequence.current) { setLibrary(result); setLoaded(true); }
    } catch (failure) { if (current === sequence.current) setError(failure.message); }
    finally { if (current === sequence.current) setLoading(false); }
  }, [projectId]);

  const invalidateRequests = useCallback(() => { sequence.current++; detailSequence.current++; }, []);
  useEffect(() => { load(); return invalidateRequests; }, [load, invalidateRequests]);
  useEffect(() => {
    let active = true;
    projectsApi.getProjects().then(result => { if (active) setProjects(Array.isArray(result) ? result : result.projects || []); }).catch(failure => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, []);

  const select = useCallback(async key => {
    const current = ++detailSequence.current;
    setSelectedKey(key); setDetail(null); setError('');
    try { const result = await skillLibraryApi.detail(key); if (current === detailSequence.current) setDetail(result); }
    catch (failure) { if (current === detailSequence.current) setError(failure.message); }
  }, []);

  const mutate = async (label, action, key = '') => {
    if (busy) return;
    setBusy(label); setError(''); setNotice('');
    try {
      const result = await action();
      if (result?.status === 'pending' || result?.status === 'denied' || result?.decision === 'ask') throw new Error(tx('s.SkillLibraryPanel.9'));
      setNotice(tx('s.SkillLibraryPanel.12', { label, value: result?.skill?.cleanup_pending ? tx('s.SkillLibraryPanel.10') : result?.verification?.status === 'blocked' ? tx('s.SkillLibraryPanel.11') : '' }));
      await load();
      if (key) await select(key);
      else { setSelectedKey(''); setDetail(null); detailSequence.current++; }
      return result;
    } catch (failure) { setError(failure.message); return null; }
    finally { setBusy(''); }
  };

  const install = async body => {
    const result = await mutate(tx('s.SkillLibraryPanel.13'), () => skillLibraryApi.install(body));
    if (result?.skill) { setInstalling(false); await select(result.skill.key); }
  };
  const manage = (skill, operation, source) => mutate(OPERATIONS[operation], () => skillLibraryApi.manage({ key: skill.key, expected_revision: skill.revision, operation, ...(source ? { source } : {}) }), operation === 'uninstall' ? '' : skill.key);
  const items = library.installed.filter(item => `${item.id} ${item.source.location || ''}`.toLowerCase().includes(query.toLowerCase()));
  const selected = library.installed.find(item => item.key === selectedKey);
  useEffect(() => {
    if (selected && detail && (detail.skill.revision !== selected.revision || detail.skill.enabled !== selected.enabled)) select(selected.key);
  }, [detail, select, selected]);

  return (
    <section className="skill-library" aria-label={tx('s.SkillLibraryPanel.14')} aria-busy={Boolean(busy) || loading}>
      <div className="skill-library-heading">
        <div><h2><BookOpen size={16} aria-hidden="true" /> {tx('s.SkillLibraryPanel.14')}</h2><p>{tx('s.SkillLibraryPanel.15')}</p>{library.pi_version && <small>Pi {library.pi_version}</small>}</div>
        <div className="skill-library-actions">
          <button type="button" className="btn btn-secondary" disabled={Boolean(busy) || loading} onClick={load}><RefreshCw size={14} />{tx('s.SkillLibraryPanel.16')}</button>
          <button type="button" className="btn" disabled={Boolean(busy)} onClick={() => setInstalling(value => !value)}><Plus size={14} />{installing ? tx('s.SkillLibraryPanel.17') : tx('s.SkillLibraryPanel.18')}</button>
        </div>
      </div>
      <div className="skill-library-filters">
        <label><span className="ds-mono-label">{tx('s.SkillLibraryPanel.19')}</span><select aria-label={tx('s.SkillLibraryPanel.20')} value={projectId} disabled={Boolean(busy)} onChange={event => { setProjectId(event.target.value); setSelectedKey(''); setDetail(null); setError(''); setNotice(''); detailSequence.current++; }}>
          <option value="">{tx('s.SkillLibraryPanel.21')}</option>{projects.map(project => <option value={project.id} key={project.id}>{projectOptionLabel(project, nodesById, project.name || project.id)}</option>)}
        </select></label>
        <label><span className="ds-mono-label">{tx('s.SkillLibraryPanel.22')}</span><input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={tx('s.SkillLibraryPanel.23')} /></label>
      </div>
      {error && <p className="skill-library-error" role="alert">{error}</p>}
      {(busy || notice) && <p className="skill-library-notice" role="status">{busy ? <><LoaderCircle size={14} className="spin-animation" />{tx('s.SkillLibraryPanel.24')}{busy}…</> : <><Check size={14} />{notice}</>}</p>}
      {installing && <InstallForm projectId={projectId} busy={Boolean(busy)} onInstall={install} />}
      <SkillLibrarySections
        busy={Boolean(busy)}
        detail={selected ? <SkillDetail key={selected.key} detail={detail} skill={selected} busy={Boolean(busy)} onManage={manage} onVerify={() => mutate(tx('s.SkillLibraryPanel.25'), () => skillLibraryApi.verify(selected.key), selected.key)} /> : null}
        groups={splitSkillsByKind(items)}
        loading={loading && !loaded}
        onSelect={select}
        query={query}
        selectedKey={selected?.key || ''}
      />
      <SkillLocalImportPanel key={projectId} projectId={projectId} installed={library.installed} discovered={library.discovered} query={query} onImported={result => { setNotice(''); return load({ silent: true }).then(() => result?.skill?.key && select(result.skill.key)); }} />
    </section>
  );
}

/** TD-5 第 7 节：技能库分"知识型""可执行"两个区块；候选安装列表统一展示。 */
export function SkillLibrarySections({ busy = false, detail = null, groups, loading = false, onSelect, query = '', selectedKey = '' }) {
  return SKILL_SECTIONS.map(section => {
    const skills = groups[section.kind] || [];
    const selectedHere = skills.some(skill => skill.key === selectedKey);
    return (
      <section aria-label={tx('s.SkillLibraryPanel.26', { title: section.title })} className="skill-kind-section" data-kind={section.kind} key={section.kind}>
        <div className="skill-kind-head">
          <div>
            <span className="ds-mono-label">{section.index} · {section.label} · {loading ? '…' : skills.length}</span>
            <h3>{section.title}</h3>
            <p>{section.hint}</p>
          </div>
        </div>
        {loading ? <p className="skill-library-empty" role="status">{tx('s.SkillLibraryPanel.27')}</p> : (
          <div className="skill-library-grid">
            <div className="skill-library-list" aria-label={tx('s.SkillLibraryPanel.28', { title: section.title })}>
              {skills.length ? skills.map(skill => <button type="button" key={skill.key} aria-current={selectedKey === skill.key} className={selectedKey === skill.key ? 'active' : ''} onClick={() => onSelect(skill.key)} disabled={busy}>
                <strong>{skill.id}</strong><span>{skill.enabled ? (skill.effective_enabled === false ? tx('s.SkillLibraryPanel.29') : tx('s.SkillLibraryPanel.30')) : tx('s.SkillLibraryPanel.31')} · {skill.scope === 'project' ? tx('s.SkillLibraryPanel.32') : tx('s.SkillLibraryPanel.33')}</span><small>{skill.source?.origin ? tx('s.SkillLibraryPanel.34', { value: SOURCE_LABELS[skill.source.kind] }) : SOURCE_LABELS[skill.source?.kind]}</small>
              </button>) : <p className="skill-library-empty">{query ? tx('s.SkillLibraryPanel.35') : section.kind === 'knowledge' ? tx('s.SkillLibraryPanel.36') : tx('s.SkillLibraryPanel.37')}</p>}
            </div>
            {selectedHere && detail ? detail : <div className="skill-library-empty">{tx('s.SkillLibraryPanel.38')}</div>}
          </div>
        )}
      </section>
    );
  });
}

function InstallForm({ projectId, busy, onInstall }) {
  const [draft, setDraft] = useState({ id: '', kind: 'git', location: '', ref: '', subdirectory: '', content: '', enabled: true });
  const [inspection, setInspection] = useState({ busy: false, error: '', candidates: [] });
  const update = event => { setDraft(previous => ({ ...previous, [event.target.name]: event.target.type === 'checkbox' ? event.target.checked : event.target.value })); setInspection({ busy: false, error: '', candidates: [] }); };
  const sourceInput = () => draft.kind === 'inline' ? { kind: 'inline', content: draft.content } : { kind: draft.kind, location: draft.location.trim(), ...(draft.ref && draft.kind === 'git' ? { ref: draft.ref.trim() } : {}), ...(draft.subdirectory ? { subdirectory: draft.subdirectory.trim() } : {}) };
  const inspect = async () => {
    setInspection({ busy: true, error: '', candidates: [] });
    try {
      const result = await skillLibraryApi.inspect(sourceInput());
      setInspection({ busy: false, error: '', candidates: result.candidates });
    } catch (error) { setInspection({ busy: false, error: error.message, candidates: [] }); }
  };
  const submit = event => {
    event.preventDefault();
    const source = sourceInput();
    onInstall({ id: draft.id.trim(), scope: projectId ? 'project' : 'instance', ...(projectId ? { project_id: projectId } : {}), source, enabled: draft.enabled });
  };
  return <form className="skill-library-form" onSubmit={submit} aria-busy={busy || inspection.busy}>
    <h3>{tx('s.SkillLibraryPanel.39')}{projectId ? tx('s.SkillLibraryPanel.32') : tx('s.SkillLibraryPanel.21')}</h3>
    <div className="skill-library-form-fields">
      <label><span className="ds-mono-label">{tx('s.SkillLibraryPanel.40')}</span><input name="id" value={draft.id} onChange={update} required pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={64} placeholder={tx('s.SkillLibraryPanel.41')} disabled={busy || inspection.busy} /></label>
      <label><span className="ds-mono-label">{tx('s.SkillLibraryPanel.42')}</span><select name="kind" value={draft.kind} onChange={update} disabled={busy || inspection.busy}>{Object.entries(SOURCE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      {draft.kind !== 'inline' && <label className="skill-library-wide"><span className="ds-mono-label">{draft.kind === 'git' ? tx('s.SkillLibraryPanel.43') : tx('s.SkillLibraryPanel.44')}</span><input name="location" value={draft.location} onChange={update} required disabled={busy || inspection.busy} placeholder={draft.kind === 'git' ? 'https://github.com/owner/repository' : '/absolute/path/to/skill'} /></label>}
      {draft.kind === 'git' && <label><span className="ds-mono-label">{tx('s.SkillLibraryPanel.45')}</span><input name="ref" value={draft.ref} onChange={update} disabled={busy || inspection.busy} placeholder={tx('s.SkillLibraryPanel.46')} /></label>}
      {draft.kind !== 'inline' && <label><span className="ds-mono-label">{tx('s.SkillLibraryPanel.47')}</span><input name="subdirectory" value={draft.subdirectory} onChange={update} disabled={busy || inspection.busy} placeholder={tx('s.SkillLibraryPanel.48')} /></label>}
      {draft.kind === 'inline' && <label className="skill-library-wide"><span className="ds-mono-label">{tx('s.SkillLibraryPanel.49')}</span><textarea name="content" value={draft.content} onChange={update} required rows={10} maxLength={131072} disabled={busy || inspection.busy} placeholder={tx('s.SkillLibraryPanel.50')} /></label>}
    </div>
    <label className="skill-library-checkbox"><input type="checkbox" name="enabled" checked={draft.enabled} onChange={update} disabled={busy || inspection.busy} />{tx('s.SkillLibraryPanel.51')}</label>
    {inspection.error && <p className="skill-library-error" role="alert">{inspection.error}</p>}
    {inspection.candidates.length > 0 && <div className="skill-library-actions" aria-label={tx('s.SkillLibraryPanel.52')}>{inspection.candidates.map(candidate => <button key={`${candidate.id}-${candidate.subdirectory}`} className="btn btn-secondary" type="button" disabled={busy || inspection.busy} onClick={() => setDraft(previous => ({ ...previous, id: candidate.id, subdirectory: candidate.subdirectory }))}>{candidate.id}</button>)}</div>}
    <div className="skill-library-actions"><button type="button" className="btn btn-secondary" disabled={busy || inspection.busy} onClick={inspect}>{inspection.busy ? <LoaderCircle size={14} className="spin-animation" /> : <RefreshCw size={14} />}{tx('s.SkillLibraryPanel.53')}</button><button type="submit" className="btn btn-secondary" disabled={busy || inspection.busy}><Download size={14} />{tx('s.SkillLibraryPanel.54')}</button><small>{tx('s.SkillLibraryPanel.55')}</small></div>
  </form>;
}

function SkillDetail({ detail, skill, busy, onManage, onVerify }) {
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [editing, setEditing] = useState(false);
  const [content, setContent] = useState('');
  const [editRevision, setEditRevision] = useState('');
  const verification = detail?.verification;
  return <div className="skill-library-detail">
    <div><h3>{skill.id}</h3><p>{skill.source.origin ? tx('s.SkillLibraryPanel.56', { path: skill.source.origin.path }) : skill.source.location || tx('s.SkillLibraryPanel.57')}</p></div>
    <dl className="skill-library-facts"><div><dt>STATUS</dt><dd>{skill.enabled ? (skill.effective_enabled === false ? tx('s.SkillLibraryPanel.29') : tx('s.SkillLibraryPanel.30')) : tx('s.SkillLibraryPanel.31')}</dd></div><div><dt>VERSION</dt><dd>{skill.digest.slice(0, 12)}</dd></div><div><dt>SOURCE</dt><dd>{SOURCE_LABELS[skill.source.kind]}</dd></div><div><dt>KIND</dt><dd>{skill.skill_kind === 'executable' ? tx('s.SkillLibraryPanel.58') : tx('s.SkillLibraryPanel.59')}</dd></div></dl>
    <div className="skill-library-actions">
      <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => onManage(skill, skill.enabled ? 'disable' : 'enable')}>{skill.enabled ? tx('s.SkillLibraryPanel.2') : tx('s.SkillLibraryPanel.1')}</button>
      <button type="button" className="btn btn-secondary" disabled={busy} onClick={onVerify}><ShieldCheck size={14} />{tx('s.SkillLibraryPanel.60')}</button>
      {skill.source.origin ? null : skill.source.kind === 'inline' ? <button type="button" className="btn btn-secondary" disabled={busy || !detail} onClick={() => { setContent(detail.instructions); setEditRevision(skill.revision); setEditing(value => !value); }}>{tx('s.SkillLibraryPanel.61')}</button> : <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => onManage(skill, 'update')}>{tx('s.SkillLibraryPanel.62')}</button>}
      <button type="button" className="btn btn-secondary" disabled={busy || skill.revisions.length < 2} onClick={() => onManage(skill, 'rollback')}>{tx('s.SkillLibraryPanel.63')}</button>
      <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setConfirmRemove(value => !value)}>{tx('s.SkillLibraryPanel.5')}</button>
    </div>
    {skill.source.origin && <p>{tx('s.SkillLibraryPanel.64')}</p>}
    {confirmRemove && <div className="skill-library-confirm"><p>{tx('s.SkillLibraryPanel.5')} {skill.id} {tx('s.SkillLibraryPanel.65')}</p><div className="skill-library-actions"><button type="button" className="btn btn-secondary" disabled={busy} onClick={() => onManage(skill, 'uninstall')}>{tx('s.SkillLibraryPanel.66')}</button><button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setConfirmRemove(false)}>{tx('s.SkillLibraryPanel.67')}</button></div></div>}
    {editing && <form className="skill-library-form" onSubmit={async event => { event.preventDefault(); const result = await onManage({ ...skill, revision: editRevision }, 'update', { kind: 'inline', content }); if (result) setEditing(false); }}><label><span className="ds-mono-label">SKILL.md</span><textarea rows={12} value={content} onChange={event => setContent(event.target.value)} disabled={busy} required /></label><button type="submit" className="btn btn-secondary" disabled={busy}>{tx('s.SkillLibraryPanel.68')}</button></form>}
    {!detail ? <p role="status">{tx('s.SkillLibraryPanel.69')}</p> : <>
      <div className="skill-library-verification"><h4>{tx('s.SkillLibraryPanel.70')} {verification.status === 'ready' ? tx('s.SkillLibraryPanel.71') : verification.status === 'disabled' ? tx('s.SkillLibraryPanel.31') : tx('s.SkillLibraryPanel.72')}</h4><p>{verification.note}</p>{verification.diagnostics.map((item, index) => <p className="skill-library-error" key={`${item.code}-${index}`}>{item.message}</p>)}{verification.scripts.length > 0 && <p>{tx('s.SkillLibraryPanel.73')} {verification.scripts.length} {tx('s.SkillLibraryPanel.74')}</p>}</div>
      <details open className="skill-library-instructions"><summary>{tx('s.SkillLibraryPanel.75')}</summary><pre>{detail.instructions}</pre></details>
      <details><summary>{tx('s.SkillLibraryPanel.76')}{skill.revisions.length}{tx('s.SkillLibraryPanel.77')}</summary><ul>{[...skill.revisions].reverse().map(item => <li key={item.revision}><code>{item.digest.slice(0, 12)}</code> · {new Date(item.installed_at).toLocaleString(getAppLocale(), withAppTimeZone({ hour12: false }))} {item.revision === skill.revision ? tx('s.SkillLibraryPanel.78') : ''}</li>)}</ul></details>
    </>}
  </div>;
}
