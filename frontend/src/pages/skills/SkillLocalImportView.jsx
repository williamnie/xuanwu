import { AlertTriangle, Check, Download, LoaderCircle, RefreshCw } from 'lucide-react';
import { candidateBlocker, candidateKey, groupCandidatesByCategory } from './skillSectionsModel.js';
import { tx } from '../../i18n/tx.js';
import { FileIssues, ImportCandidate } from './SkillImportCandidate.jsx';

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
