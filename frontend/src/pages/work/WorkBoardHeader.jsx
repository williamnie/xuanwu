import { projectOptionLabel } from '../../utils/projectOptionLabel.js';
import { useProjectNodes } from '../../store/useProjectNodes.js';
import { Columns3, List, Plus, RefreshCw, Search } from 'lucide-react';
import { useI18n } from '../../i18n/context.js';
import { tx } from '../../i18n/tx.js';

export default function WorkBoardHeader({ onShowRunning, runningCount = 0, onCreate, onProjectChange, onSourceChange, onQueryChange, onRefresh, refreshing, onViewChange, projectId, projects, query, source, view }) {
  const nodesById = useProjectNodes();
  const { t } = useI18n();
  return (
    <header className="work-ledger-header">
      <div className="work-ledger-title">
        <div className="work-ledger-heading-row">
          <h1>{t('work.board')}</h1>
        </div>
        <p className="work-ledger-note">{tx('s.work.WorkBoardHeader.10')}</p>
      </div>
      <div className="work-ledger-actions">
        <label className="work-header-search">
          <Search size={15} />
          <input
            aria-label={t('board.search')}
            onChange={event => onQueryChange(event.target.value)}
            placeholder={t('board.searchPlaceholder')}
            type="search"
            value={query}
          />
        </label>
        {projects.length > 1 ? (
          <select aria-label={tx('s.work.WorkBoardHeader.1')} className="form-control work-header-project" onChange={event => onProjectChange(event.target.value)} value={projectId}>
            <option value="">{tx('s.work.WorkBoardHeader.2')}</option>
            {projects.map(project => <option key={project.id} value={project.id}>{projectOptionLabel(project, nodesById, project.name || project.id)}</option>)}
          </select>
        ) : null}
        <label className="work-header-source">
          <span className="ds-mono-label">{t('board.source')}</span>
          <select aria-label={t('board.source')} className="form-control work-header-project" onChange={event => onSourceChange(event.target.value)} value={source}>
            <option value="">{t('board.sourceAll')}</option>
            <option value="github">GitHub</option>
            <option value="manual">{t('board.sourceManual')}</option>
          </select>
        </label>
        {runningCount > 0 && onShowRunning ? (
          <button className="work-action-secondary work-running-filter" onClick={onShowRunning} title={tx('s.work.WorkBoardHeader.9')} type="button">
            <span className="status-dot running" aria-hidden="true" />
            {tx('s.work.WorkBoardHeader.8', { count: runningCount })}
          </button>
        ) : null}
        <div className="work-view-toggle" role="group" aria-label={tx('s.work.WorkBoardHeader.3')}>
          <button aria-label={tx('s.work.WorkBoardHeader.4')} aria-pressed={view === 'list'} onClick={() => onViewChange('list')} title={tx('s.work.WorkBoardHeader.5')} type="button"><List size={14} /></button>
          <button aria-label={tx('s.work.WorkBoardHeader.6')} aria-pressed={view === 'board'} onClick={() => onViewChange('board')} title={tx('s.work.WorkBoardHeader.7')} type="button"><Columns3 size={14} /></button>
        </div>
        <button aria-busy={refreshing} aria-label={t('work.refresh')} className="work-action-secondary work-action-icon" onClick={onRefresh} title={t('work.refresh')} type="button">
          <RefreshCw className={refreshing ? 'is-spinning' : undefined} size={14} />
        </button>
        <button className="work-action-primary" onClick={onCreate} type="button">
          <Plus size={16} /> {t('board.newWork')}
        </button>
      </div>
    </header>
  );
}
