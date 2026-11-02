import { AlertTriangle, Check, EyeOff, Pencil, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { piMemoryImportApi } from '../../api/piMemoryClient.js';
import { message } from '../../store/toastStore.js';
import { IMPORT_KINDS, importEdits, originLabel } from './memoryPageModel.js';

/**
 * TD-9 第 4 节：打开即重新扫描（只读源文件），候选逐条"收进来"（可先改正文与 kind）或"忽略"。
 * 像秘密的候选（blocked）只展示原因，不能导入。不提供不经筛选的批量入库。
 */
export default function MemoryImportPanel({ onImported }) {
  const [state, setState] = useState({ loading: true, error: '', candidates: [], blocked: [], counts: null, serverLocal: true });
  const [drafts, setDrafts] = useState({});
  const [busy, setBusy] = useState('');
  const scan = useCallback(async () => {
    setState(current => ({ ...current, loading: true, error: '' }));
    try {
      const result = await piMemoryImportApi.scan();
      const blocked = await piMemoryImportApi.candidates('blocked');
      setState({
        loading: false, error: '', candidates: result?.candidates || [], blocked: blocked?.candidates || [],
        counts: result?.counts || null, serverLocal: result?.server_local !== false,
      });
    } catch (error) {
      setState(current => ({ ...current, loading: false, error: error.message || '扫描失败' }));
    }
  }, []);
  useEffect(() => { void scan(); }, [scan]);

  const act = async (candidate, action) => {
    setBusy(`${candidate.id}:${action}`);
    try {
      if (action === 'accept') await piMemoryImportApi.accept(candidate.id, importEdits(candidate, drafts[candidate.id]));
      else await piMemoryImportApi.ignore(candidate.id);
      message.success(action === 'accept' ? '已收进记忆' : '已忽略，同一内容不再出现');
      setState(current => ({ ...current, candidates: current.candidates.filter(entry => entry.id !== candidate.id) }));
      if (action === 'accept') onImported?.();
    } catch (error) {
      message.error(error.message || '操作失败');
    } finally {
      setBusy('');
    }
  };
  const updateDraft = (id, patch) => setDrafts(current => ({ ...current, [id]: { ...(current[id] || {}), ...patch } }));
  return <MemoryImportView busy={busy} drafts={drafts} onAction={act} onDraftChange={updateDraft} onRescan={scan} state={state} />;
}

export function MemoryImportView({ busy = '', drafts = {}, onAction, onDraftChange, onRescan, state }) {
  return (
    <section aria-busy={state.loading} aria-label="导入记忆" className="pi-memory-import">
      <header className="pi-memory-import__head">
        <span className="pi-memory-label">IMPORT · CODEX / CLAUDE CODE</span>
        <span className="pi-memory-muted">{state.candidates.length} 条待筛选{state.blocked.length ? ` · ${state.blocked.length} 条已拦截` : ''}</span>
        <button className="btn btn-secondary" disabled={state.loading || Boolean(busy)} onClick={onRescan} type="button">
          <RefreshCw className={state.loading ? 'is-spinning' : ''} size={14} />重新扫描
        </button>
      </header>
      {!state.serverLocal ? <p className="pi-memory-notice"><AlertTriangle size={14} />读取的是服务器上的目录，不是你当前这台电脑。</p> : null}
      {state.error ? <p className="pi-memory-error" role="alert">{state.error}</p> : null}
      {!state.loading && !state.error && state.candidates.length === 0 ? <p className="pi-memory-muted">没有新的候选。源文件更新后重新扫描会出现新内容；忽略过的不再出现。</p> : null}
      {state.candidates.length > 0 ? (
        <ul className="pi-memory-import__list">
          {state.candidates.map(candidate => (
            <ImportCandidate busy={busy} candidate={candidate} draft={drafts[candidate.id]} key={candidate.id} onAction={onAction} onDraftChange={onDraftChange} />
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

function CandidateHead({ candidate }) {
  return (
    <div className="pi-memory-candidate__head">
      <span className="pi-memory-pill">{originLabel(candidate.origin)}</span>
      <span className="pi-memory-card__path">{candidate.file}{candidate.section ? ` · ${candidate.section}` : ''}</span>
      {candidate.project_hint ? <span className="pi-memory-muted">项目 {candidate.project_hint}</span> : null}
    </div>
  );
}

function ImportCandidate({ busy, candidate, draft, onAction, onDraftChange }) {
  const editing = Boolean(draft?.editing);
  const content = draft?.content ?? candidate.content;
  const kind = draft?.kind ?? candidate.suggested_kind;
  const locked = Boolean(busy);
  return (
    <li className="pi-memory-candidate">
      <CandidateHead candidate={candidate} />
      {editing
        ? <textarea aria-label="候选正文" className="form-control pi-memory-card__content" onChange={event => onDraftChange(candidate.id, { content: event.target.value })} rows={3} value={content} />
        : <p className="pi-memory-card__text">{content}</p>}
      <div className="pi-memory-card__actions">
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
