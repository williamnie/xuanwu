import { AlertTriangle, Check, Download, LoaderCircle, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { skillLibraryApi } from '../../api/skillLibrary.js';
import {
  AGENT_LABELS, candidateActionLabel, candidateBlocker, candidateKey, candidateStatus, formatBytes, importRequest, importResultText,
} from './skillSectionsModel.js';
import { tx } from '../../i18n/tx.js';

/**
 * TD-5 第 7 节 / TD-8 B3：从本机 Claude Code、Codex、Pi 的 skills 目录导入知识型技能。
 * 打开即扫描（只读源目录）；按用户选择逐个导入。丢弃清单与秘密拦截原因直接展示；被拦的不能导入。
 */
export default function SkillLocalImportPanel({ projectId = '', onImported, installed, discovered = [], query = '' }) {
  const [state, setState] = useState({ loading: true, error: '', candidates: [], sources: [] });
  const [busy, setBusy] = useState('');
  const [selected, setSelected] = useState([]);
  const [result, setResult] = useState(null);
  const sequence = useRef(0);
  const scan = useCallback(async () => {
    const current = ++sequence.current;
    setState(previous => ({ ...previous, loading: true, error: '' }));
    try {
      const response = await skillLibraryApi.localImportCandidates(projectId);
      if (current === sequence.current) setState({ loading: false, error: '', candidates: response?.candidates || [], sources: response?.sources || [], server_local: response?.server_local });
    } catch (failure) {
      if (current === sequence.current) setState(previous => ({ ...previous, loading: false, error: failure.message || tx('s.skills.SkillLocalImportPanel.1'), candidates: [] }));
    }
  }, [projectId]);
  const invalidate = useCallback(() => { sequence.current++; }, []);
  useEffect(() => { void scan(); return invalidate; }, [scan, invalidate]);

  const importCandidates = async candidates => {
    if (busy || !candidates.length) return;
    const results = [];
    setResult(null);
    for (const candidate of candidates) {
      if (candidateBlocker(candidate)) continue;
      setBusy(candidateKey(candidate));
      try {
        const response = await skillLibraryApi.localImport(importRequest(candidate));
        results.push({ ok: true, text: importResultText(response), notices: response?.notices || [], dropped: response?.dropped || [] });
        setSelected(previous => previous.filter(key => key !== candidateKey(candidate)));
        await onImported?.(response);
      } catch (failure) {
        results.push({ ok: false, text: tx('s.skills.SkillLocalImportPanel.3', { value: candidate.id || candidate.name, value2: failure.message || tx('s.skills.SkillLocalImportPanel.2') }), notices: [], dropped: [] });
      }
    }
    setResult({ ok: results.every(item => item.ok), text: results.map(item => item.text).join(tx('s.skills.SkillLocalImportPanel.4')), notices: results.flatMap(item => item.notices), dropped: results.flatMap(item => item.dropped) });
    if (results.some(item => item.ok)) await scan();
    setBusy('');
  };
  const candidates = state.candidates.filter(candidate => !installed || candidate.status !== 'imported');
  const missing = discovered.filter(skill => !installed?.some(item => item.id === skill.id) && !state.candidates.some(item => item.id === skill.id));
  const visible = [...candidates, ...missing.map(skill => ({
    id: skill.id, name: skill.name, description: skill.description, source: skill.source_path,
    agent: skill.source_path?.startsWith('codex-') ? 'codex' : 'pi',
    problems: [tx('s.skills.SkillLocalImportPanel.5')], importable: false,
  }))].filter(candidate => `${candidate.id} ${candidate.source}`.toLowerCase().includes(query.toLowerCase()));
  const selectedCandidates = visible.filter(candidate => selected.includes(candidateKey(candidate)) && !candidateBlocker(candidate));
  const toggle = candidate => setSelected(previous => previous.includes(candidateKey(candidate))
    ? previous.filter(key => key !== candidateKey(candidate)) : [...previous, candidateKey(candidate)]);
  return <SkillLocalImportView selected={selected} onToggle={toggle} selectedCount={selectedCandidates.length} onInstallSelected={() => importCandidates(selectedCandidates)} busy={busy} onImport={candidate => importCandidates([candidate])} onRescan={scan} result={result} state={{ ...state, candidates: visible }} />;
}

export function SkillLocalImportView({ busy = '', onImport, onRescan, result = null, state, selected = [], onToggle, selectedCount = 0, onInstallSelected }) {
  const importable = state.candidates.filter(candidate => !candidateBlocker(candidate)).length;
  return (
    <section aria-busy={state.loading || Boolean(busy)} aria-label={tx('s.skills.SkillLocalImportPanel.6')} className="skill-import">
      <header className="skill-import-head">
        <h3>{tx('s.skills.SkillLocalImportPanel.6')}</h3>
        <small>{state.loading ? tx('s.skills.SkillLocalImportPanel.7') : tx('s.skills.SkillLocalImportPanel.8', { candidatesLength: state.candidates.length, importable })}</small>
        {onInstallSelected && <button className="btn btn-secondary" disabled={state.loading || Boolean(busy) || !selectedCount} onClick={onInstallSelected} type="button">{tx('s.skills.SkillLocalImportPanel.9')}{selectedCount}{tx('s.skills.SkillLocalImportPanel.10')}</button>}
        <button className="btn btn-secondary" disabled={state.loading || Boolean(busy)} onClick={onRescan} type="button">
          <RefreshCw className={state.loading ? 'spin-animation' : ''} size={14} />{tx('s.skills.SkillLocalImportPanel.11')}</button>
      </header>
      {state.server_local === false && <p>{tx('s.skills.SkillLocalImportPanel.12')}</p>}
      <p>{tx('s.skills.SkillLocalImportPanel.13')}</p>
      {state.sources.length > 0 && <p className="skill-import-sources"><span className="ds-mono-label">SOURCES</span>{state.sources.map(source => <code key={source.agent}>{source.display}</code>)}</p>}
      {state.error && <p className="skill-library-error" role="alert">{state.error}</p>}
      {result && <div className={result.ok ? 'skill-import-result' : 'skill-import-result is-error'} role={result.ok ? 'status' : 'alert'}>
        <p>{result.ok ? <Check size={14} /> : <AlertTriangle size={14} />}{result.text}</p>
        {result.notices.map(notice => <p key={notice}>{notice}</p>)}
        {result.dropped.length > 0 && <FileIssues label={tx('s.skills.SkillLocalImportPanel.14')} items={result.dropped} />}
      </div>}
      {!state.loading && !state.error && state.candidates.length === 0 && <p className="skill-library-empty">{tx('s.skills.SkillLocalImportPanel.15')}</p>}
      {state.candidates.length > 0 && <ul className="skill-import-list" aria-label={tx('s.skills.SkillLocalImportPanel.16')}>
        {state.candidates.map(candidate => <ImportCandidate selected={selected.includes(candidateKey(candidate))} onToggle={onToggle} busy={busy} candidate={candidate} key={candidateKey(candidate)} onImport={onImport} />)}
      </ul>}
    </section>
  );
}

function ImportCandidate({ busy, candidate, onImport, selected, onToggle }) {
  const status = candidateStatus(candidate);
  const blocker = candidateBlocker(candidate);
  const working = busy === candidateKey(candidate);
  return (
    <li className="skill-import-candidate" data-status={candidate.status}>
      <div className="skill-import-copy">
        <div className="skill-import-candidate-head">
          {onToggle && <input type="checkbox" aria-label={tx('s.skills.SkillLocalImportPanel.17', { value: candidate.id || candidate.name })} checked={selected} disabled={Boolean(busy) || Boolean(blocker)} onChange={() => onToggle(candidate)} />}
          <span className="ds-mono-label">{AGENT_LABELS[candidate.agent] || candidate.agent}</span>
          <strong>{candidate.id || candidate.name}</strong>
          <span className="skill-import-pill" data-tone={status.tone}>{status.text}</span>
          <small>{candidate.source}/{candidate.name}{candidate.file_count != null && tx('s.skills.SkillLocalImportPanel.18', { file_count: candidate.file_count, formatBytes: formatBytes(candidate.total_bytes) })}{candidate.scope === 'project' ? tx('s.skills.SkillLocalImportPanel.19') : ''}</small>
        </div>
        {candidate.description && <p>{candidate.description}</p>}
        {(candidate.notices || []).map(notice => <p className="skill-import-notice" key={notice}><AlertTriangle size={14} />{notice}</p>)}
        {candidate.blocked?.length > 0 && <FileIssues label={tx('s.skills.SkillLocalImportPanel.20')} items={candidate.blocked} tone="error" open />}
        {candidate.dropped?.length > 0 && <FileIssues label={tx('s.skills.SkillLocalImportPanel.14')} items={candidate.dropped} />}
      </div>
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
      <summary>{label}{tx('s.skills.SkillLocalImportPanel.21')}{items.length}{tx('s.skills.SkillLocalImportPanel.10')}</summary>
      <ul>{items.map(item => <li key={`${item.path}:${item.reason}`}><code>{item.path}</code><span>{item.reason}</span></li>)}</ul>
    </details>
  );
}
