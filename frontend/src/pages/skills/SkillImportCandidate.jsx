import { AlertTriangle, Download, LoaderCircle } from 'lucide-react';
import {
  AGENT_LABELS,
  candidateActionLabel,
  candidateBlocker,
  candidateKey,
  candidateStatus,
  candidateSummary,
  formatBytes,
} from './skillSectionsModel.js';
import { tx } from '../../i18n/tx.js';

export function ImportCandidate({ busy, candidate, onImport, selected, onToggle }) {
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

export function FileIssues({ items, label, open = false, tone = '' }) {
  return (
    <details className={tone === 'error' ? 'skill-import-files is-error' : 'skill-import-files'} open={open}>
      <summary>{label}{tx('s.skills.SkillLocalImportPanel.21')}{items.length}{tx('s.skills.SkillLocalImportPanel.10')}</summary>
      <ul>{items.map(item => <li key={`${item.path}:${item.reason}`}><code>{item.path}</code><span>{item.reason}</span></li>)}</ul>
    </details>
  );
}
