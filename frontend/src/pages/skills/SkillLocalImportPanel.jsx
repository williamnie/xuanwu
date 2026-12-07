import { AlertTriangle, Check, Download, LoaderCircle, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { skillLibraryApi } from '../../api/skillLibrary.js';
import {
  AGENT_LABELS,
  candidateActionLabel,
  candidateBlocker,
  candidateKey,
  candidateStatus,
  candidateSummary,
  formatBytes,
  groupCandidatesByCategory,
  importRequest,
  importResultText,
} from './skillSectionsModel.js';
import { tx } from '../../i18n/tx.js';

/**
 * TD-5 第 7 节 / TD-8 B3：从本机 Claude Code、Codex、Agents、Pi 及项目目录发现并导入技能。
 * 自动按技能 ID 去重并按用途分类，支持按组/全选勾选后一键批量导入。
 */
export default function SkillLocalImportPanel({ projectId = '', onImported, installed, discovered = [], query = '' }) {
  const [state, setState] = useState({ loading: true, error: '', candidates: [], sources: [], duplicate_count: 0 });
  const [busy, setBusy] = useState('');
  const [progress, setProgress] = useState(null);
  const [selected, setSelected] = useState([]);
  const [activeCategory, setActiveCategory] = useState('all');
  const [result, setResult] = useState(null);
  const sequence = useRef(0);

  const scan = useCallback(async () => {
    const current = ++sequence.current;
    setState(previous => ({ ...previous, loading: true, error: '' }));
    try {
      const response = await skillLibraryApi.localImportCandidates(projectId);
      if (current === sequence.current) {
        setState({
          loading: false,
          error: '',
          candidates: response?.candidates || [],
          sources: response?.sources || [],
          duplicate_count: response?.duplicate_count || 0,
          server_local: response?.server_local,
        });
      }
    } catch (failure) {
      if (current === sequence.current) {
        setState(previous => ({ ...previous, loading: false, error: failure.message || tx('s.skills.SkillLocalImportPanel.1'), candidates: [] }));
      }
    }
  }, [projectId]);

  const invalidate = useCallback(() => { sequence.current++; }, []);
  useEffect(() => { void scan(); return invalidate; }, [scan, invalidate]);

  const importCandidates = async candidates => {
    const targets = candidates.filter(candidate => !candidateBlocker(candidate));
    if (busy || !targets.length) return;
    const results = [];
    let lastSucceeded = null;
    setResult(null);
    setProgress(targets.length > 1 ? { done: 0, total: targets.length } : null);
    for (let index = 0; index < targets.length; index++) {
      const candidate = targets[index];
      setBusy(candidateKey(candidate));
      if (targets.length > 1) setProgress({ done: index + 1, total: targets.length });
      try {
        const response = await skillLibraryApi.localImport(importRequest(candidate));
        lastSucceeded = response;
        results.push({ ok: true, text: importResultText(response), notices: response?.notices || [], dropped: response?.dropped || [] });
        setSelected(previous => previous.filter(key => key !== candidateKey(candidate)));
      } catch (failure) {
        results.push({
          ok: false,
          text: tx('s.skills.SkillLocalImportPanel.3', { value: candidate.id || candidate.name, value2: failure.message || tx('s.skills.SkillLocalImportPanel.2') }),
          notices: [],
          dropped: [],
        });
      }
    }
    setResult({
      ok: results.every(item => item.ok),
      text: results.map(item => item.text).join(tx('s.skills.SkillLocalImportPanel.4')),
      notices: results.flatMap(item => item.notices),
      dropped: results.flatMap(item => item.dropped),
    });
    if (lastSucceeded) {
      await Promise.all([onImported?.(lastSucceeded), scan()]);
    }
    setProgress(null);
    setBusy('');
  };

  const candidates = state.candidates.filter(candidate => !installed || candidate.status !== 'imported');
  const hasSkill = (list, skill) => list.some(item => item.id === skill.id || item.id === skill.name || item.id === skill.id?.split(':').at(-1));
  const missing = discovered.filter(skill =>
    !skill.source_path?.startsWith('repo:')
    && !skill.source_path?.startsWith('runner-package:')
    && !skill.source_path?.startsWith('runtime:')
    && !(installed && hasSkill(installed, skill))
    && !hasSkill(state.candidates, skill)
  );
  const needle = query.trim().toLowerCase();
  const visible = [...candidates, ...missing.map(skill => ({
    id: skill.id,
    name: skill.name,
    description: skill.description,
    source: skill.source_path,
    agent: skill.source_path?.startsWith('codex-') ? 'codex' : 'pi',
    problems: [tx('s.skills.SkillLocalImportPanel.5')],
    importable: false,
  }))].filter(candidate => !needle || `${candidate.id} ${candidate.source} ${candidate.summary || ''} ${candidate.description || ''}`.toLowerCase().includes(needle));

  const selectedCandidates = visible.filter(candidate => selected.includes(candidateKey(candidate)) && !candidateBlocker(candidate));
  const toggle = candidate => setSelected(previous => previous.includes(candidateKey(candidate))
    ? previous.filter(key => key !== candidateKey(candidate))
    : [...previous, candidateKey(candidate)]);
  const toggleMany = (items, selectAll) => {
    const keys = items.filter(item => !candidateBlocker(item)).map(candidateKey);
    if (!keys.length) return;
    setSelected(previous => selectAll
      ? [...new Set([...previous, ...keys])]
      : previous.filter(key => !keys.includes(key)));
  };
  const clearSelected = () => setSelected([]);

  return (
    <SkillLocalImportView
      activeCategory={activeCategory}
      busy={busy}
      onCategoryChange={setActiveCategory}
      onClearSelected={clearSelected}
      onImport={candidate => importCandidates([candidate])}
      onInstallSelected={() => importCandidates(selectedCandidates)}
      onRescan={scan}
      onToggle={toggle}
      onToggleMany={toggleMany}
      progress={progress}
      result={result}
      selected={selected}
      selectedCount={selectedCandidates.length}
      state={{ ...state, candidates: visible }}
    />
  );
}

export function SkillLocalImportView({
  activeCategory = 'all',
  busy = '',
  onCategoryChange,
  onClearSelected,
  onImport,
  onInstallSelected,
  onRescan,
  onToggle,
  onToggleMany,
  progress = null,
  result = null,
  selected = [],
  selectedCount = 0,
  state,
}) {
  const groups = groupCandidatesByCategory(state.candidates);
  const showCategoryTabs = groups.length > 1 && Boolean(onCategoryChange);
  const effectiveCategory = showCategoryTabs && groups.some(group => group.key === activeCategory) ? activeCategory : 'all';
  const filteredGroups = effectiveCategory === 'all' ? groups : groups.filter(group => group.key === effectiveCategory);
  const filteredCandidates = effectiveCategory === 'all' ? state.candidates : filteredGroups.flatMap(group => group.items);
  const importable = state.candidates.filter(candidate => !candidateBlocker(candidate)).length;
  const filteredImportable = filteredCandidates.filter(candidate => !candidateBlocker(candidate));
  const allFilteredSelected = filteredImportable.length > 0 && filteredImportable.every(item => selected.includes(candidateKey(item)));

  return (
    <section aria-busy={state.loading || Boolean(busy)} aria-label={tx('s.skills.SkillLocalImportPanel.6')} className="skill-import">
      <header className="skill-import-head">
        <div className="skill-import-title">
          <h3>{tx('s.skills.SkillLocalImportPanel.6')}</h3>
          <small>
            {state.loading
              ? tx('s.skills.SkillLocalImportPanel.7')
              : `${tx('s.skills.SkillLocalImportPanel.8', { candidatesLength: state.candidates.length, importable })}${state.duplicate_count > 0 ? tx('s.skills.SkillLocalImportPanel.22', { count: state.duplicate_count }) : ''}`}
          </small>
        </div>
        <div className="skill-import-head-actions">
          {onToggleMany && filteredImportable.length > 0 && (
            <button
              className="btn btn-secondary"
              disabled={state.loading || Boolean(busy)}
              onClick={() => onToggleMany(filteredImportable, !allFilteredSelected)}
              type="button"
            >
              {allFilteredSelected ? tx('s.skills.SkillLocalImportPanel.24') : tx('s.skills.SkillLocalImportPanel.23')}
            </button>
          )}
          {onInstallSelected && (
            <button
              className="btn btn-secondary"
              disabled={state.loading || Boolean(busy) || !selectedCount}
              onClick={onInstallSelected}
              type="button"
            >
              {progress
                ? tx('s.skills.SkillLocalImportPanel.32', { done: progress.done, total: progress.total })
                : `${tx('s.skills.SkillLocalImportPanel.9')}${selectedCount}${tx('s.skills.SkillLocalImportPanel.10')}`}
            </button>
          )}
          <button className="btn btn-secondary" disabled={state.loading || Boolean(busy)} onClick={onRescan} type="button">
            <RefreshCw className={state.loading ? 'spin-animation' : ''} size={14} />{tx('s.skills.SkillLocalImportPanel.11')}
          </button>
        </div>
      </header>

      {state.server_local === false && <p>{tx('s.skills.SkillLocalImportPanel.12')}</p>}
      <p>{tx('s.skills.SkillLocalImportPanel.13')}</p>
      {state.sources.length > 0 && (
        <p className="skill-import-sources">
          <span className="ds-mono-label">SOURCES</span>
          {state.sources.map(source => <code key={source.agent}>{source.display}</code>)}
        </p>
      )}
      {state.error && <p className="skill-library-error" role="alert">{state.error}</p>}
      {result && (
        <div className={result.ok ? 'skill-import-result' : 'skill-import-result is-error'} role={result.ok ? 'status' : 'alert'}>
          <p>{result.ok ? <Check size={14} /> : <AlertTriangle size={14} />}{result.text}</p>
          {result.notices.map(notice => <p key={notice}>{notice}</p>)}
          {result.dropped.length > 0 && <FileIssues label={tx('s.skills.SkillLocalImportPanel.14')} items={result.dropped} />}
        </div>
      )}

      {showCategoryTabs && (
        <div className="skill-import-tabs" role="tablist" aria-label={tx('s.skills.SkillLocalImportPanel.33')}>
          <button
            type="button"
            role="tab"
            aria-selected={effectiveCategory === 'all'}
            className={effectiveCategory === 'all' ? 'skill-import-tab active' : 'skill-import-tab'}
            onClick={() => onCategoryChange('all')}
          >
            {tx('s.skills.skillSectionsModel.cat.all')} ({state.candidates.length})
          </button>
          {groups.map(group => (
            <button
              key={group.key}
              type="button"
              role="tab"
              aria-selected={effectiveCategory === group.key}
              className={effectiveCategory === group.key ? 'skill-import-tab active' : 'skill-import-tab'}
              onClick={() => onCategoryChange(group.key)}
            >
              {group.label} ({group.items.length})
            </button>
          ))}
        </div>
      )}

      {!state.loading && !state.error && state.candidates.length === 0 && (
        <p className="skill-library-empty">{tx('s.skills.SkillLocalImportPanel.15')}</p>
      )}

      {filteredCandidates.length > 0 && (
        effectiveCategory === 'all' && groups.length > 1 ? (
          <div className="skill-import-groups" aria-label={tx('s.skills.SkillLocalImportPanel.16')}>
            {groups.map(group => {
              const groupImportable = group.items.filter(item => !candidateBlocker(item));
              const groupAllSelected = groupImportable.length > 0 && groupImportable.every(item => selected.includes(candidateKey(item)));
              return (
                <div className="skill-import-group" key={group.key}>
                  <div className="skill-import-group-head">
                    <span className="ds-mono-label">{group.index} · {group.label} · {group.items.length}</span>
                    {onToggleMany && groupImportable.length > 0 && (
                      <button
                        type="button"
                        className="skill-import-link"
                        disabled={state.loading || Boolean(busy)}
                        onClick={() => onToggleMany(groupImportable, !groupAllSelected)}
                      >
                        {groupAllSelected ? tx('s.skills.SkillLocalImportPanel.26') : tx('s.skills.SkillLocalImportPanel.25')}
                      </button>
                    )}
                  </div>
                  <ul className="skill-import-list">
                    {group.items.map(candidate => (
                      <ImportCandidate
                        busy={busy}
                        candidate={candidate}
                        key={candidateKey(candidate)}
                        onImport={onImport}
                        onToggle={onToggle}
                        selected={selected.includes(candidateKey(candidate))}
                      />
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        ) : (
          <ul className="skill-import-list" aria-label={tx('s.skills.SkillLocalImportPanel.16')}>
            {filteredCandidates.map(candidate => (
              <ImportCandidate
                busy={busy}
                candidate={candidate}
                key={candidateKey(candidate)}
                onImport={onImport}
                onToggle={onToggle}
                selected={selected.includes(candidateKey(candidate))}
              />
            ))}
          </ul>
        )
      )}

      {onInstallSelected && selectedCount > 0 && (
        <div className="skill-import-bar" role="region" aria-label={tx('s.skills.SkillLocalImportPanel.30', { count: selectedCount })}>
          <span>{tx('s.skills.SkillLocalImportPanel.30', { count: selectedCount })}</span>
          <div className="skill-import-head-actions">
            {onClearSelected && (
              <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={onClearSelected} type="button">
                {tx('s.skills.SkillLocalImportPanel.31')}
              </button>
            )}
            <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={onInstallSelected} type="button">
              {progress
                ? <><LoaderCircle className="spin-animation" size={14} />{tx('s.skills.SkillLocalImportPanel.32', { done: progress.done, total: progress.total })}</>
                : <><Download size={14} />{tx('s.skills.SkillLocalImportPanel.34', { count: selectedCount })}</>}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function ImportCandidate({ busy, candidate, onImport, selected, onToggle }) {
  const status = candidateStatus(candidate);
  const blocker = candidateBlocker(candidate);
  const working = busy === candidateKey(candidate);
  const summary = candidateSummary(candidate);
  const hasFullDescription = Boolean(candidate.description && candidate.summary && candidate.description.length > candidate.summary.length + 12);
  const duplicateExtra = (candidate.sources_found?.length || 0) > 1 ? candidate.sources_found.length - 1 : 0;
  // 若有 script_count，则用紧凑徽标展示脚本数，避免每行重复展示长提示；保留非脚本类提示（如 ADR-0058 manifest）。
  const visibleNotices = (candidate.notices || []).filter(notice =>
    !(candidate.script_count > 0 && /带\s*\d+\s*个脚本|includes?\s+\d+\s+scripts?/i.test(notice))
  );

  return (
    <li className={selected ? 'skill-import-candidate is-selected' : 'skill-import-candidate'} data-status={candidate.status}>
      <div className="skill-import-copy">
        <div className="skill-import-candidate-head">
          {onToggle && (
            <input
              type="checkbox"
              aria-label={tx('s.skills.SkillLocalImportPanel.17', { value: candidate.id || candidate.name })}
              checked={selected}
              disabled={Boolean(busy) || Boolean(blocker)}
              onChange={() => onToggle(candidate)}
            />
          )}
          <span className="ds-mono-label">{AGENT_LABELS[candidate.agent] || candidate.agent}</span>
          <strong>{candidate.id || candidate.name}</strong>
          <span className="skill-import-pill" data-tone={status.tone}>{status.text}</span>
          {candidate.script_count > 0 && (
            <span className="skill-import-pill">{tx('s.skills.SkillLocalImportPanel.27', { count: candidate.script_count })}</span>
          )}
          {duplicateExtra > 0 && (
            <span className="skill-import-pill" title={candidate.sources_found.join('\n')}>
              {tx('s.skills.SkillLocalImportPanel.28', { count: duplicateExtra })}
            </span>
          )}
          <small>
            {candidate.source}/{candidate.name}
            {candidate.file_count != null && tx('s.skills.SkillLocalImportPanel.18', { file_count: candidate.file_count, formatBytes: formatBytes(candidate.total_bytes) })}
            {candidate.scope === 'project' ? tx('s.skills.SkillLocalImportPanel.19') : ''}
          </small>
        </div>
        {summary && <p className="skill-import-summary">{summary}</p>}
        {hasFullDescription && (
          <details className="skill-import-more">
            <summary>{tx('s.skills.SkillLocalImportPanel.29')}</summary>
            <p>{candidate.description}</p>
          </details>
        )}
        {visibleNotices.map(notice => <p className="skill-import-notice" key={notice}><AlertTriangle size={14} />{notice}</p>)}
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
