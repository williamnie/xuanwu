import { useState } from 'react';
import { AlertTriangle, Check, Edit3, Loader2, Send, Trash2, X } from 'lucide-react';
import { mattersApi } from '../../api/matters.js';
import { tx } from '../../i18n/tx.js';
import { canSendMatterDraft } from './mattersModel.js';
import './MatterDrafts.css';

export function MatterDraftList({ matterId, drafts = [], onChanged }) {
  const [editingKey, setEditingKey] = useState('');
  const [editText, setEditText] = useState('');
  const [busyKey, setBusyKey] = useState('');
  const [error, setError] = useState('');

  if (!drafts.length) return null;

  const keyOf = (draft) => `${draft.entity_type}:${draft.entity_id}`;

  async function handleSend(draft, overrideContent) {
    if (!canSendMatterDraft(draft)) return;
    const key = keyOf(draft);
    setBusyKey(key);
    setError('');
    try {
      if (draft.entity_type === 'pi_action_proposal') {
        await mattersApi.sendProposalDraft(draft.entity_id, overrideContent);
      } else {
        await mattersApi.approveImReplyDraft(draft.entity_id);
      }
      setEditingKey('');
      await onChanged?.();
    } catch (err) {
      setError(err?.message || tx('matters.draft.sendFailed'));
    } finally {
      setBusyKey('');
    }
  }

  async function handleVoid(draft) {
    const key = keyOf(draft);
    setBusyKey(key);
    setError('');
    try {
      await mattersApi.voidDraft(matterId, {
        entityType: draft.entity_type,
        entityId: draft.entity_id,
        reason: tx('matters.draft.voidReason'),
      });
      setEditingKey('');
      await onChanged?.();
    } catch (err) {
      setError(err?.message || tx('matters.draft.voidFailed'));
    } finally {
      setBusyKey('');
    }
  }

  return (
    <section className="matter-detail-section">
      <div className="matter-section-head">
        <span className="ds-mono-label">{tx('matters.label.drafts')}</span>
        <span className="ds-mono-label">{drafts.length}</span>
      </div>
      {error ? <div className="matter-inline-error" role="alert">{error}</div> : null}
      <div className="matter-draft-list">
        {drafts.map((draft) => {
          const key = keyOf(draft);
          const busy = busyKey === key;
          const isEditing = editingKey === key;
          const isClosed = draft.status === 'rejected' || draft.status === 'approved' || draft.status === 'sent';
          const canSend = canSendMatterDraft(draft);

          if (isClosed) {
            return (
              <div className="matter-draft-closed" key={key}>
                <span className="ds-mono-label">{draft.status === 'rejected' ? tx('matters.label.voided') : tx('matters.label.sent')}</span>
                <span className="matter-draft-closed-text">
                  {draft.target_label} · {draft.status === 'rejected' ? tx('matters.draft.voidedLabel') : tx('matters.draft.sentLabel')}
                </span>
              </div>
            );
          }

          return (
            <div className={`matter-draft-card ${draft.stale ? 'is-stale' : ''}`} key={key}>
              <div className="matter-draft-head">
                <span className="matter-draft-target">{draft.target_label}</span>
                {draft.stale ? (
                  <span className="matter-stale-badge">
                    <AlertTriangle aria-hidden="true" size={13} />
                    <span>{tx('matters.draft.staleBadge')}</span>
                  </span>
                ) : (
                  <span className="ds-mono-label">{tx('matters.label.ready')}</span>
                )}
              </div>

              {isEditing ? (
                <textarea
                  aria-label={tx('matters.draft.editLabel')}
                  className="matter-textarea"
                  onChange={(e) => setEditText(e.target.value)}
                  rows={3}
                  value={editText}
                />
              ) : (
                <p className={`matter-draft-body ${draft.stale ? 'is-stale' : ''}`}>{draft.content || tx('matters.draft.emptyBody')}</p>
              )}

              {draft.stale ? (
                <p className="matter-stale-hint">
                  {tx('matters.draft.staleHint', { reason: draft.stale_reason || 'fact_changed' })}
                </p>
              ) : null}

              <div className="matter-action-row">
                {isEditing ? (
                  <>
                    <button
                      className="btn btn-secondary btn-sm"
                      disabled={busy || !editText.trim()}
                      onClick={() => handleSend(draft, editText.trim())}
                      type="button"
                    >
                      {busy ? <Loader2 aria-hidden="true" className="spin" size={13} /> : <Check aria-hidden="true" size={13} />}
                      <span>{tx('matters.draft.editAndSend')}</span>
                    </button>
                    <button
                      className="btn btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() => setEditingKey('')}
                      type="button"
                    >
                      <X aria-hidden="true" size={13} />
                      <span>{tx('matters.draft.cancel')}</span>
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      className="btn btn-secondary btn-sm"
                      disabled={busy || !canSend}
                      onClick={() => handleSend(draft)}
                      title={draft.stale ? tx('matters.draft.staleTitle') : tx('matters.draft.sendTitle')}
                      type="button"
                    >
                      {busy ? <Loader2 aria-hidden="true" className="spin" size={13} /> : <Send aria-hidden="true" size={13} />}
                      <span>{draft.stale ? tx('matters.draft.staleBlocked') : tx('matters.draft.send')}</span>
                    </button>
                    {draft.editable ? (
                      <button
                        className="btn btn-secondary btn-sm"
                        disabled={busy}
                        onClick={() => { setEditingKey(key); setEditText(draft.content || ''); }}
                        type="button"
                      >
                        <Edit3 aria-hidden="true" size={13} />
                        <span>{tx('matters.draft.edit')}</span>
                      </button>
                    ) : null}
                    <button
                      className="btn btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() => handleVoid(draft)}
                      type="button"
                    >
                      <Trash2 aria-hidden="true" size={13} />
                      <span>{tx('matters.draft.void')}</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
