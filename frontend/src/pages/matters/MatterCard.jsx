import { AlertTriangle, FolderGit2, MessageSquareText } from 'lucide-react';
import { tx } from '../../i18n/tx.js';
import { formatMatterTime, matterOriginTag, matterStatusMeta } from './mattersModel.js';

export function MatterCard({ matter, selected = false, compact = false, onSelect }) {
  const status = matterStatusMeta(matter.status);
  const originTag = matterOriginTag(matter.origin_kind);
  const hasStaleDraft = Number(matter.stale_draft_count || 0) > 0;
  const hasDraft = Number(matter.draft_count || 0) > 0;

  return (
    <button
      className={`matter-card ${selected ? 'active' : ''} ${compact ? 'compact' : ''}`}
      onClick={() => onSelect?.(matter)}
      type="button"
    >
      <span className={`status-dot matter-dot-${status.tone}`} aria-hidden="true" />
      <div className="matter-card-body">
        <div className="matter-card-meta">
          <span className="ds-mono-label">{status.label}</span>
          <span className="ds-mono-label">{originTag}</span>
          {matter.project_id ? (
            <span className="matter-card-project">
              <FolderGit2 aria-hidden="true" size={13} />
              <span>{matter.project_id}</span>
            </span>
          ) : (
            <span className="ds-mono-label">{tx('matters.label.personal')}</span>
          )}
          <time className="matter-card-time">{formatMatterTime(matter.updated_at || matter.created_at)}</time>
        </div>
        <div className="matter-card-title">{matter.title}</div>
        {!compact && matter.intent_preview ? (
          <div className="matter-card-preview">{matter.intent_preview}</div>
        ) : null}
        {hasStaleDraft ? (
          <div className="matter-card-stale-note">
            <AlertTriangle aria-hidden="true" size={13} />
            <span>{tx('matters.card.staleNote')}</span>
          </div>
        ) : hasDraft ? (
          <div className="matter-card-draft-note">
            <MessageSquareText aria-hidden="true" size={13} />
            <span>{tx('matters.card.draftNote')}</span>
          </div>
        ) : null}
      </div>
    </button>
  );
}
