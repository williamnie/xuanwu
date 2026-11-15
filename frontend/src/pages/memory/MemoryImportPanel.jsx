import { AlertTriangle, Check, ChevronDown, ChevronRight, EyeOff, Pencil, RefreshCw, Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { piMemoryImportApi } from '../../api/piMemoryClient.js';
import { message } from '../../store/toastStore.js';
import {
  DEFAULT_IMPORT_FILTERS, filterImportCandidates, IMPORT_GROUPS, IMPORT_KINDS, importEdits, importGroupCounts, importPreview,
  importProjectName, importProjectOptions, originLabel,
} from './memoryPageModel.js';
import '../PiMemoryPanel.css';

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
      setState(current => ({ ...current, loading: false, error: error.message || '扫描失败' }));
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
      message.success(action === 'accept' ? '已收进记忆' : '已忽略，同一内容不再出现');
      removeHandled([candidate.id]);
      if (action === 'accept') onImported?.();
    } catch (error) {
      message.error(error.message || '操作失败');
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
        failures.push(error.message || '操作失败');
      }
    }
    removeHandled(done);
    if (done.length) message.success(`${done.length} 条已${action === 'accept' ? '收进记忆' : '忽略'}`);
    if (failures.length) message.error(`${failures.length} 条没成：${[...new Set(failures)].join('；')}`);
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
    <section aria-busy={state.loading} aria-label="导入记忆" className="pi-memory-import">
      <header className="pi-memory-import__head">
        <span className="pi-memory-label">IMPORT · CODEX / CLAUDE CODE</span>
        <span className="pi-memory-muted">{state.candidates.length} 条待筛选{state.blocked.length ? ` · ${state.blocked.length} 条已拦截` : ''}</span>
        <button className="btn btn-secondary" disabled={state.loading || Boolean(busy)} onClick={onRescan} type="button">
          <RefreshCw className={state.loading ? 'is-spinning' : ''} size={14} />重新扫描
        </button>
      </header>
      <p className="pi-memory-muted">
        别的 agent 的记忆里有不少是写给它自己的指令，所以每一条都要过你的手：收进来的记成"我说的"并带上出处，忽略的以后不再出现。
        「历史任务」是 Codex 每次干活的回顾，通常只值得留下少数几条。
      </p>
      {!state.serverLocal ? <p className="pi-memory-notice"><AlertTriangle size={14} />本机读取的是服务器上的目录，同时扫描在线节点。</p> : null}
      {state.machines?.map(machine => (
        <p className={machine.errors.length ? 'pi-memory-notice' : 'pi-memory-muted'} key={machine.machine}>
          {machine.machine_name} · {machine.count} 条{machine.truncated ? '（结果已截断）' : ''}
          {machine.errors.length ? ` · ${machine.errors.join('；')}` : ''}
        </p>
      ))}
      {state.error ? <p className="pi-memory-error" role="alert">{state.error}</p> : null}
      {state.candidates.length > 0 ? (
        <div className="pi-memory-filters">
          <div aria-label="候选类型" className="pi-memory-tabs" role="tablist">
            {IMPORT_GROUPS.map(group => (
              <button aria-selected={filters.group === group.id} key={group.id || 'all'} onClick={() => set('group', group.id)} role="tab" type="button">
                {group.label} {counts[group.id]}
              </button>
            ))}
          </div>
          <div className="pi-memory-filter-row">
            <label className="pi-memory-search">
              <Search size={14} />
              <input aria-label="搜索候选" className="form-control" onChange={event => set('q', event.target.value)} placeholder="搜正文、段落或项目" value={filters.q} />
            </label>
            <label className="pi-memory-select">
              <span className="pi-memory-label">PROJECT</span>
              <select className="form-control" onChange={event => set('project', event.target.value)} value={filters.project}>
                <option value="">全部</option>
                {projects.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
              </select>
            </label>
          </div>
          <div className="pi-memory-bulk">
            <span className="pi-memory-label">SELECTED · {chosen.length}</span>
            <button className="btn btn-secondary" disabled={shown.length === 0 || Boolean(busy)} onClick={() => onSelectShown?.(allShownChosen ? [] : shown.map(candidate => candidate.id))} type="button">
              {allShownChosen ? '取消勾选' : `勾选筛选出的 ${shown.length} 条`}
            </button>
            <button className="btn btn-secondary" data-action="bulk-accept" disabled={chosen.length === 0 || Boolean(busy)} onClick={() => onBulk?.('accept')} type="button">
              <Check size={14} />{busy === 'bulk:accept' ? '处理中…' : `收进勾选的 ${chosen.length} 条`}
            </button>
            <button className="btn btn-secondary" data-action="bulk-ignore" disabled={chosen.length === 0 || Boolean(busy)} onClick={() => onBulk?.('ignore')} type="button">
              <EyeOff size={14} />{busy === 'bulk:ignore' ? '处理中…' : `忽略勾选的 ${chosen.length} 条`}
            </button>
          </div>
        </div>
      ) : null}
      {!state.loading && !state.error && state.candidates.length === 0 ? <p className="pi-memory-muted">没有新的候选。源文件更新后重新扫描会出现新内容；忽略过的不再出现。</p> : null}
      {state.candidates.length > 0 && shown.length === 0 ? <p className="pi-memory-muted">没有符合筛选条件的候选。</p> : null}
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
        <ul className="pi-memory-import__list" aria-label="已拦截的候选">
          {state.blocked.map(candidate => (
            <li className="pi-memory-candidate is-blocked" key={candidate.id}>
              <CandidateHead candidate={candidate} />
              <p className="pi-memory-error">{candidate.block_reason || '内容像秘密，不能导入'}；改掉源文件后重新扫描。</p>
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
        <input aria-label="勾选这条候选" checked={Boolean(checked)} disabled={disabled} onChange={event => onSelect(candidate.id, event.target.checked)} type="checkbox" />
      ) : null}
      <span className="pi-memory-pill">{originLabel(candidate.origin)}</span>
      <span className="pi-memory-muted" title={candidate.machine || 'local'}>{candidate.machine_name || (candidate.machine && candidate.machine !== 'local' ? candidate.machine : '本机')}</span>
      {candidate.section ? <span className="pi-memory-card__path">{candidate.section}</span> : null}
      {project ? <span className="pi-memory-muted" title={candidate.project_hint}>项目 {project}</span> : null}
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
        ? <textarea aria-label="候选正文" className="form-control pi-memory-card__content" onChange={event => onDraftChange(candidate.id, { content: event.target.value })} rows={6} value={content} />
        : <p className="pi-memory-card__text">{preview.text}</p>}
      <div className="pi-memory-card__actions">
        {!editing && (preview.clipped || open) ? (
          <button className="btn btn-secondary" onClick={() => onDraftChange(candidate.id, { open: !open })} type="button">
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}{open ? '收起' : `展开全文（${String(content).length} 字）`}
          </button>
        ) : null}
        <label className="pi-memory-select">
          <span className="pi-memory-label">KIND</span>
          <select className="form-control" onChange={event => onDraftChange(candidate.id, { kind: event.target.value })} value={kind}>
            {IMPORT_KINDS.map(entry => <option key={entry} value={entry}>{entry}</option>)}
          </select>
        </label>
        <button className="btn btn-secondary" disabled={locked} onClick={() => onDraftChange(candidate.id, { editing: !editing })} type="button"><Pencil size={14} />{editing ? '收起编辑' : '编辑'}</button>
        <button className="btn btn-secondary" data-action="accept" disabled={locked || !String(content).trim()} onClick={() => onAction(candidate, 'accept')} type="button">
          <Check size={14} />{busy === `${candidate.id}:accept` ? '处理中…' : '收进来'}
        </button>
        <button className="btn btn-secondary" data-action="ignore" disabled={locked} onClick={() => onAction(candidate, 'ignore')} type="button">
          <EyeOff size={14} />{busy === `${candidate.id}:ignore` ? '处理中…' : '忽略'}
        </button>
      </div>
    </li>
  );
}
