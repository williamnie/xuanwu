import { AlertTriangle, Check, Download, LoaderCircle, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { skillLibraryApi } from '../../api/skillLibrary.js';
import {
  AGENT_LABELS, candidateActionLabel, candidateBlocker, candidateKey, candidateStatus, formatBytes, importRequest, importResultText,
} from './skillSectionsModel.js';

/**
 * TD-5 第 7 节 / TD-8 B3：从本机 Claude Code、Codex、Pi 的 skills 目录导入知识型技能。
 * 打开即扫描（只读源目录）；逐个导入，不提供批量。丢弃清单与秘密拦截原因直接展示；被拦的不能导入。
 */
export default function SkillLocalImportPanel({ projectId = '', onImported }) {
  const [state, setState] = useState({ loading: true, error: '', candidates: [], sources: [] });
  const [busy, setBusy] = useState('');
  const [result, setResult] = useState(null);
  const sequence = useRef(0);
  const scan = useCallback(async () => {
    const current = ++sequence.current;
    setState(previous => ({ ...previous, loading: true, error: '' }));
    try {
      const response = await skillLibraryApi.localImportCandidates(projectId);
      if (current === sequence.current) setState({ loading: false, error: '', candidates: response?.candidates || [], sources: response?.sources || [] });
    } catch (failure) {
      if (current === sequence.current) setState(previous => ({ ...previous, loading: false, error: failure.message || '扫描本机技能目录失败', candidates: [] }));
    }
  }, [projectId]);
  const invalidate = useCallback(() => { sequence.current++; }, []);
  useEffect(() => { void scan(); return invalidate; }, [scan, invalidate]);

  const importOne = async candidate => {
    if (busy) return;
    setBusy(candidateKey(candidate)); setResult(null);
    try {
      const response = await skillLibraryApi.localImport(importRequest(candidate));
      setResult({ ok: true, text: importResultText(response), notices: response?.notices || [], dropped: response?.dropped || [] });
      await onImported?.(response);
      await scan();
    } catch (failure) {
      setResult({ ok: false, text: failure.message || '导入失败', notices: [], dropped: [] });
    } finally { setBusy(''); }
  };
  return <SkillLocalImportView busy={busy} onImport={importOne} onRescan={scan} result={result} state={state} />;
}

export function SkillLocalImportView({ busy = '', onImport, onRescan, result = null, state }) {
  const importable = state.candidates.filter(candidate => !candidateBlocker(candidate)).length;
  return (
    <section aria-busy={state.loading || Boolean(busy)} aria-label="从本机导入知识型技能" className="skill-import">
      <header className="skill-import-head">
        <span className="ds-mono-label">IMPORT · CLAUDE CODE / CODEX / PI</span>
        <small>{state.loading ? '正在扫描…' : `${state.candidates.length} 个候选 · ${importable} 个可导入`}</small>
        <button className="btn btn-secondary" disabled={state.loading || Boolean(busy)} onClick={onRescan} type="button">
          <RefreshCw className={state.loading ? 'spin-animation' : ''} size={14} />重新扫描
        </button>
      </header>
      <p>只复制 .md / .txt / .yaml / .yml / .json 文字文件（单个 ≤ 256KB，整个 ≤ 2MB）；脚本、二进制和隐藏文件不会导入。导入后是知识型技能。</p>
      {state.sources.length > 0 && <p className="skill-import-sources"><span className="ds-mono-label">SOURCES</span>{state.sources.map(source => <code key={source.agent}>{source.display}</code>)}</p>}
      {state.error && <p className="skill-library-error" role="alert">{state.error}</p>}
      {result && <div className={result.ok ? 'skill-import-result' : 'skill-import-result is-error'} role={result.ok ? 'status' : 'alert'}>
        <p>{result.ok ? <Check size={14} /> : <AlertTriangle size={14} />}{result.text}</p>
        {result.notices.map(notice => <p key={notice}>{notice}</p>)}
        {result.dropped.length > 0 && <FileIssues label="丢弃的文件" items={result.dropped} />}
      </div>}
      {!state.loading && !state.error && state.candidates.length === 0 && <p className="skill-library-empty">这些目录里没有找到技能（需要含 SKILL.md 的子目录）。</p>}
      {state.candidates.length > 0 && <ul className="skill-import-list" aria-label="导入候选">
        {state.candidates.map(candidate => <ImportCandidate busy={busy} candidate={candidate} key={candidateKey(candidate)} onImport={onImport} />)}
      </ul>}
    </section>
  );
}

function ImportCandidate({ busy, candidate, onImport }) {
  const status = candidateStatus(candidate);
  const blocker = candidateBlocker(candidate);
  const working = busy === candidateKey(candidate);
  return (
    <li className="skill-import-candidate" data-status={candidate.status}>
      <div className="skill-import-candidate-head">
        <span className="ds-mono-label">{AGENT_LABELS[candidate.agent] || candidate.agent}</span>
        <strong>{candidate.id || candidate.name}</strong>
        <span className="skill-import-pill" data-tone={status.tone}>{status.text}</span>
        <small>{candidate.source}/{candidate.name} · {candidate.file_count} 个文件 · {formatBytes(candidate.total_bytes)}{candidate.scope === 'project' ? ' · 当前项目' : ''}</small>
      </div>
      {candidate.description && <p>{candidate.description}</p>}
      {(candidate.notices || []).map(notice => <p className="skill-import-notice" key={notice}><AlertTriangle size={14} />{notice}</p>)}
      {candidate.blocked?.length > 0 && <FileIssues label="秘密拦截" items={candidate.blocked} tone="error" open />}
      {candidate.dropped?.length > 0 && <FileIssues label="丢弃的文件" items={candidate.dropped} />}
      <div className="skill-library-actions">
        <button className="btn btn-secondary" data-action="import" disabled={Boolean(busy) || Boolean(blocker)} onClick={() => onImport(candidate)} type="button">
          {working ? <LoaderCircle className="spin-animation" size={14} /> : <Download size={14} />}{candidateActionLabel(candidate)}
        </button>
        {blocker && <small className={candidate.blocked?.length || candidate.problems?.length ? 'skill-library-error' : ''}>{blocker}</small>}
      </div>
    </li>
  );
}

function FileIssues({ items, label, open = false, tone = '' }) {
  return (
    <details className={tone === 'error' ? 'skill-import-files is-error' : 'skill-import-files'} open={open}>
      <summary>{label}（{items.length}）</summary>
      <ul>{items.map(item => <li key={`${item.path}:${item.reason}`}><code>{item.path}</code><span>{item.reason}</span></li>)}</ul>
    </details>
  );
}
