import { AlertTriangle, Check, ChevronDown, ChevronRight, EyeOff, Pencil, RefreshCw, Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { piMemoryImportApi } from '../../api/piMemoryClient.js';
import { message } from '../../store/toastStore.js';
import { IMPORT_KINDS, importEdits, originLabel } from './memoryPageModel.js';
import { DEFAULT_IMPORT_FILTERS, filterImportCandidates, IMPORT_GROUPS, importGroupCounts, importPreview, importProjectName, importProjectOptions } from './memoryImportModel.js';
import { memorySectionLabel } from './memorySections.js';
import '../PiMemoryPanel.css';
import { tx } from '../../i18n/tx.js';

/**
 * TD-9 第 4 节 + 朱雀 ImportMemory 的筛选方式：打开即重新扫描（只读源文件）；按"偏好与经验 / 历史任务"、项目和关键词筛，
 * 长正文默认折叠。每条都要你勾选或单独点"收进来"才入库，可先改正文与 kind；像秘密的候选（blocked）只展示原因，不能导入。
 */
export default function MemoryImportPanel({ onImported }) {
  const [state, setState] = useState({ loading: true, error: '', candidates: [], blocked: [], counts: null, serverLocal: true });
  const [drafts, setDrafts] = useState({});
  const [busy, setBusy] = useState('');
  const [filters, setFilters] = useState(DEFAULT_IMPORT_FILTERS);
  const [selected, setSelected] = useState(() => new Set());
  const scan = useCallback(async () => {
    setState(current => ({ ...current, loading: true, error: '' }));
    try {
      const result = await piMemoryImportApi.scan();
      const blocked = await piMemoryImportApi.candidates('blocked');
      setState({
        loading: false, error: '', candidates: result?.candidates || [], blocked: blocked?.candidates || [],
        machines: result?.machines || [], counts: result?.counts || null, serverLocal: result?.server_local !== false,
      });
      setSelected(new Set());
    } catch (error) {
      setState(current => ({ ...current, loading: false, error: error.message || tx('s.memory.MemoryImportPanel.1') }));
    }
  }, []);
  useEffect(() => { void scan(); }, [scan]);

  const removeHandled = ids => {
    const handled = new Set(ids);
    setState(current => ({ ...current, candidates: current.candidates.filter(entry => !handled.has(entry.id)) }));
    setSelected(current => new Set([...current].filter(id => !handled.has(id))));
  };

  const act = async (candidate, action) => {
    setBusy(`${candidate.id}:${action}`);
    try {
      await decide(candidate, action, drafts);
      message.success(action === 'accept' ? tx('s.memory.MemoryImportPanel.2') : tx('s.memory.MemoryImportPanel.3'));
      removeHandled([candidate.id]);
      if (action === 'accept') onImported?.();
    } catch (error) {
      message.error(error.message || tx('s.memory.MemoryImportPanel.4'));
    } finally {
      setBusy('');
    }
  };

  // 只处理你勾选的；逐条调用，失败的留在列表里并汇总原因。
  const actSelected = async action => {
    const targets = state.candidates.filter(candidate => selected.has(candidate.id));
    if (targets.length === 0) return;
    setBusy(`bulk:${action}`);
    const done = [];
    const failures = [];
    for (const candidate of targets) {
      try {
        await decide(candidate, action, drafts);
        done.push(candidate.id);
      } catch (error) {
        failures.push(error.message || tx('s.memory.MemoryImportPanel.4'));
      }
    }
    removeHandled(done);
    if (done.length) message.success(tx('s.memory.MemoryImportPanel.7', { doneLength: done.length, value: action === 'accept' ? tx('s.memory.MemoryImportPanel.5') : tx('s.memory.MemoryImportPanel.6') }));
    if (failures.length) message.error(tx('s.memory.MemoryImportPanel.9', { failuresLength: failures.length, value: [...new Set(failures)].join(tx('s.memory.MemoryImportPanel.8')) }));
    if (action === 'accept' && done.length) onImported?.();
    setBusy('');
  };

  const updateDraft = (id, patch) => setDrafts(current => ({ ...current, [id]: { ...(current[id] || {}), ...patch } }));
  const toggle = (id, checked) => setSelected(current => {
    const next = new Set(current);
    if (checked) next.add(id); else next.delete(id);
    return next;
  });
  return (
    <MemoryImportView
      busy={busy}
      drafts={drafts}
      filters={filters}
      onAction={act}
      onBulk={actSelected}
      onDraftChange={updateDraft}
      onFiltersChange={setFilters}
      onRescan={scan}
      onSelect={toggle}
      onSelectShown={ids => setSelected(new Set(ids))}
      selected={selected}
      state={state}
    />
  );
}

function decide(candidate, action, drafts) {
  return action === 'accept'
    ? piMemoryImportApi.accept(candidate.id, importEdits(candidate, drafts[candidate.id]))
    : piMemoryImportApi.ignore(candidate.id);
}

export function MemoryImportView({
  busy = '', drafts = {}, filters = DEFAULT_IMPORT_FILTERS, onAction, onBulk, onDraftChange, onFiltersChange, onRescan, onSelect,
  onSelectShown, selected = new Set(), state,
}) {
  const shown = useMemo(() => filterImportCandidates(state.candidates, filters), [state.candidates, filters]);
  const counts = useMemo(() => importGroupCounts(state.candidates), [state.candidates]);
  const projects = useMemo(() => importProjectOptions(state.candidates), [state.candidates]);
  const chosen = shown.filter(candidate => selected.has(candidate.id));
  const allShownChosen = shown.length > 0 && chosen.length === shown.length;
  const set = (key, value) => onFiltersChange?.({ ...filters, [key]: value });
  return (
    <section aria-busy={state.loading} aria-label={tx('s.memory.MemoryImportPanel.10')} className="pi-memory-import">
      <header className="pi-memory-import__head">
        <span className="pi-memory-label">IMPORT · CODEX / CLAUDE CODE</span>
        <span className="pi-memory-muted">{state.candidates.length} {tx('s.memory.MemoryImportPanel.11')}{state.blocked.length ? tx('s.memory.MemoryImportPanel.12', { blockedLength: state.blocked.length }) : ''}</span>
        <button className="btn btn-secondary" disabled={state.loading || Boolean(busy)} onClick={onRescan} type="button">
          <RefreshCw className={state.loading ? 'is-spinning' : ''} size={14} />{tx('s.memory.MemoryImportPanel.13')}</button>
      </header>
      <p className="pi-memory-muted">{tx('s.memory.MemoryImportPanel.14')}</p>
      {!state.serverLocal ? <p className="pi-memory-notice"><AlertTriangle size={14} />{tx('s.memory.MemoryImportPanel.15')}</p> : null}
      {state.machines?.map(machine => (
        <p className={machine.errors.length ? 'pi-memory-notice' : 'pi-memory-muted'} key={machine.machine}>
          {machine.machine_name} · {machine.count} {tx('s.memory.MemoryImportPanel.16')}{machine.truncated ? tx('s.memory.MemoryImportPanel.17') : ''}
          {machine.errors.length ? ` · ${machine.errors.join(tx('s.memory.MemoryImportPanel.8'))}` : ''}
        </p>
      ))}
      {state.error ? <p className="pi-memory-error" role="alert">{state.error}</p> : null}
      {state.candidates.length > 0 ? (
        <div className="pi-memory-filters">
          <div aria-label={tx('s.memory.MemoryImportPanel.18')} className="pi-memory-tabs" role="tablist">
            {IMPORT_GROUPS.map(group => (
              <button aria-selected={filters.group === group.id} key={group.id || 'all'} onClick={() => set('group', group.id)} role="tab" type="button">
                {group.label} {counts[group.id]}
              </button>
            ))}
          </div>
          <div className="pi-memory-filter-row">
            <label className="pi-memory-search">
              <Search size={14} />
              <input aria-label={tx('s.memory.MemoryImportPanel.19')} className="form-control" onChange={event => set('q', event.target.value)} placeholder={tx('s.memory.MemoryImportPanel.20')} value={filters.q} />
            </label>
            <label className="pi-memory-select">
              <span className="pi-memory-label">PROJECT</span>
              <select className="form-control" onChange={event => set('project', event.target.value)} value={filters.project}>
                <option value="">{tx('s.memory.MemoryImportPanel.21')}</option>
                {projects.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
              </select>
            </label>
          </div>
          <div className="pi-memory-bulk">
            <span className="pi-memory-label">SELECTED · {chosen.length}</span>
            <button className="btn btn-secondary" disabled={shown.length === 0 || Boolean(busy)} onClick={() => onSelectShown?.(allShownChosen ? [] : shown.map(candidate => candidate.id))} type="button">
              {allShownChosen ? tx('s.memory.MemoryImportPanel.22') : tx('s.memory.MemoryImportPanel.23', { shownLength: shown.length })}
            </button>
            <button className="btn btn-secondary" data-action="bulk-accept" disabled={chosen.length === 0 || Boolean(busy)} onClick={() => onBulk?.('accept')} type="button">
              <Check size={14} />{busy === 'bulk:accept' ? tx('s.memory.MemoryImportPanel.24') : tx('s.memory.MemoryImportPanel.25', { chosenLength: chosen.length })}
            </button>
            <button className="btn btn-secondary" data-action="bulk-ignore" disabled={chosen.length === 0 || Boolean(busy)} onClick={() => onBulk?.('ignore')} type="button">
              <EyeOff size={14} />{busy === 'bulk:ignore' ? tx('s.memory.MemoryImportPanel.24') : tx('s.memory.MemoryImportPanel.26', { chosenLength: chosen.length })}
            </button>
          </div>
        </div>
      ) : null}
      {!state.loading && !state.error && state.candidates.length === 0 ? <p className="pi-memory-muted">{tx('s.memory.MemoryImportPanel.27')}</p> : null}
      {state.candidates.length > 0 && shown.length === 0 ? <p className="pi-memory-muted">{tx('s.memory.MemoryImportPanel.28')}</p> : null}
      {shown.length > 0 ? (
        <ul className="pi-memory-import__list">
          {shown.map(candidate => (
            <ImportCandidate
              busy={busy}
              candidate={candidate}
              checked={selected.has(candidate.id)}
              draft={drafts[candidate.id]}
              key={candidate.id}
              onAction={onAction}
              onDraftChange={onDraftChange}
              onSelect={onSelect}
            />
          ))}
        </ul>
      ) : null}
      {state.blocked.length > 0 ? (
        <ul className="pi-memory-import__list" aria-label={tx('s.memory.MemoryImportPanel.29')}>
          {state.blocked.map(candidate => (
            <li className="pi-memory-candidate is-blocked" key={candidate.id}>
              <CandidateHead candidate={candidate} />
              <p className="pi-memory-error">{candidate.block_reason || tx('s.memory.MemoryImportPanel.30')}{tx('s.memory.MemoryImportPanel.31')}</p>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function CandidateHead({ candidate, checked, disabled, onSelect }) {
  const project = importProjectName(candidate.project_hint);
  return (
    <div className="pi-memory-candidate__head">
      {onSelect ? (
        <input aria-label={tx('s.memory.MemoryImportPanel.32')} checked={Boolean(checked)} disabled={disabled} onChange={event => onSelect(candidate.id, event.target.checked)} type="checkbox" />
      ) : null}
      <span className="pi-memory-pill">{originLabel(candidate.origin)}</span>
      <span className="pi-memory-muted" title={candidate.machine || 'local'}>{candidate.machine_name || (candidate.machine && candidate.machine !== 'local' ? candidate.machine : tx('s.memory.MemoryImportPanel.33'))}</span>
      {candidate.section ? <span className="pi-memory-card__path">{memorySectionLabel(candidate.section)}</span> : null}
      {project ? <span className="pi-memory-muted" title={candidate.project_hint}>{tx('s.memory.MemoryImportPanel.34')} {project}</span> : null}
      <span className="pi-memory-muted" title={candidate.file}>{candidate.file}</span>
    </div>
  );
}

function ImportCandidate({ busy, candidate, checked, draft, onAction, onDraftChange, onSelect }) {
  const editing = Boolean(draft?.editing);
  const open = Boolean(draft?.open);
  const content = draft?.content ?? candidate.content;
  const kind = draft?.kind ?? candidate.suggested_kind;
  const locked = Boolean(busy);
  const preview = importPreview(content, open);
  return (
    <li className="pi-memory-candidate">
      <CandidateHead candidate={candidate} checked={checked} disabled={locked} onSelect={onSelect} />
      {editing
        ? <textarea aria-label={tx('s.memory.MemoryImportPanel.35')} className="form-control pi-memory-card__content" onChange={event => onDraftChange(candidate.id, { content: event.target.value })} rows={6} value={content} />
        : <p className="pi-memory-card__text">{preview.text}</p>}
      <div className="pi-memory-card__actions">
        {!editing && (preview.clipped || open) ? (
          <button className="btn btn-secondary" onClick={() => onDraftChange(candidate.id, { open: !open })} type="button">
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}{open ? tx('s.memory.MemoryImportPanel.36') : tx('s.memory.MemoryImportPanel.37', { length: String(content).length })}
          </button>
        ) : null}
        <label className="pi-memory-select">
          <span className="pi-memory-label">KIND</span>
          <select className="form-control" onChange={event => onDraftChange(candidate.id, { kind: event.target.value })} value={kind}>
            {IMPORT_KINDS.map(entry => <option key={entry} value={entry}>{entry}</option>)}
          </select>
        </label>
        <button className="btn btn-secondary" disabled={locked} onClick={() => onDraftChange(candidate.id, { editing: !editing })} type="button"><Pencil size={14} />{editing ? tx('s.memory.MemoryImportPanel.38') : tx('s.memory.MemoryImportPanel.39')}</button>
        <button className="btn btn-secondary" data-action="accept" disabled={locked || !String(content).trim()} onClick={() => onAction(candidate, 'accept')} type="button">
          <Check size={14} />{busy === `${candidate.id}:accept` ? tx('s.memory.MemoryImportPanel.24') : tx('s.memory.MemoryImportPanel.40')}
        </button>
        <button className="btn btn-secondary" data-action="ignore" disabled={locked} onClick={() => onAction(candidate, 'ignore')} type="button">
          <EyeOff size={14} />{busy === `${candidate.id}:ignore` ? tx('s.memory.MemoryImportPanel.24') : tx('s.memory.MemoryImportPanel.6')}
        </button>
      </div>
    </li>
  );
}
