import { useState } from 'react';
import {
  ArrowLeft, ArrowUpRight, CheckCircle2, ChevronDown, ChevronRight,
  FolderGit2, Loader2, MessageSquare, Plus, RotateCcw, XCircle,
} from 'lucide-react';
import { mattersApi } from '../../api/matters.js';
import { tx } from '../../i18n/tx.js';
import { MatterDraftList } from './MatterDraftList.jsx';
import { formatMatterTime, isMatterOpen, matterOriginTag, matterStatusMeta } from './mattersModel.js';
import './MatterDetail.css';

export function MatterDetailPanel({
  matter,
  loading = false,
  error = '',
  onBack = null,
  onReload,
  onDiscuss = null,
  navigateTo = null,
}) {
  const [amendText, setAmendText] = useState('');
  const [busyAction, setBusyAction] = useState('');
  const [actionError, setActionError] = useState('');
  const [showEvents, setShowEvents] = useState(false);

  if (loading && !matter) {
    return (
      <div className="matter-detail-empty">
        <Loader2 aria-hidden="true" className="spin" size={16} />
        <span>{tx('matters.detail.loading')}</span>
      </div>
    );
  }
  if (error) {
    return (
      <div className="matter-detail-empty" role="alert">
        <span>{error}</span>
        <button className="btn btn-secondary btn-sm" onClick={onReload} type="button">{tx('matters.detail.retry')}</button>
      </div>
    );
  }
  if (!matter) {
    return (
      <div className="matter-detail-empty">
                <span>{tx('matters.detail.empty')}</span>
      </div>
    );
  }

  const status = matterStatusMeta(matter.status);
  const open = isMatterOpen(matter);
  const intents = matter.intents || [];
  const originalIntent = intents.find((i) => i.kind === 'original') || intents[0] || null;
  const amendments = intents.filter((i) => i.kind === 'owner_amendment');
  const issues = matter.issues || [];
  const events = matter.events || [];

  async function handleAmend(e) {
    e.preventDefault();
    const text = amendText.trim();
    if (!text) return;
    setBusyAction('amend');
    setActionError('');
    try {
      await mattersApi.amend(matter.id, text);
      setAmendText('');
      await onReload?.();
    } catch (err) {
      setActionError(err?.message || tx('matters.detail.amendFailed'));
    } finally {
      setBusyAction('');
    }
  }

  async function handleStatus(nextStatus) {
    setBusyAction(nextStatus);
    setActionError('');
    try {
      await mattersApi.setStatus(matter.id, nextStatus);
      await onReload?.();
    } catch (err) {
      setActionError(err?.message || tx('matters.detail.statusFailed'));
    } finally {
      setBusyAction('');
    }
  }

  return (
    <div className="matter-detail">
      <header className="matter-detail-header">
        {onBack ? (
          <button className="btn btn-secondary btn-sm" onClick={onBack} type="button">
            <ArrowLeft aria-hidden="true" size={13} />
            <span>{tx('matters.detail.back')}</span>
          </button>
        ) : null}
        <div className="matter-detail-heading">
          <div className="matter-card-meta">
            <span className={`status-dot matter-dot-${status.tone}`} aria-hidden="true" />
            <span className="ds-mono-label">#{matter.id}</span>
            <span className="ds-mono-label">{status.label}</span>
            <span className="ds-mono-label">{matterOriginTag(matter.origin_kind)}</span>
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
          <h2 className="matter-detail-title">{matter.title}</h2>
        </div>
      </header>

      <div className="matter-detail-toolbar">
        {onDiscuss ? (
          <button className="btn btn-secondary btn-sm" onClick={() => onDiscuss(matter)} type="button">
            <MessageSquare aria-hidden="true" size={13} />
            <span>{tx('matters.detail.discuss')}</span>
          </button>
        ) : null}
        {open ? (
          <>
            <button
              className="btn btn-secondary btn-sm"
              disabled={Boolean(busyAction)}
              onClick={() => handleStatus('done')}
              type="button"
            >
              <CheckCircle2 aria-hidden="true" size={13} />
              <span>{tx('matters.detail.markDone')}</span>
            </button>
            <button
              className="btn btn-secondary btn-sm"
              disabled={Boolean(busyAction)}
              onClick={() => handleStatus('dropped')}
              type="button"
            >
              <XCircle aria-hidden="true" size={13} />
              <span>{tx('matters.detail.drop')}</span>
            </button>
          </>
        ) : (
          <button
            className="btn btn-secondary btn-sm"
            disabled={Boolean(busyAction)}
            onClick={() => handleStatus('open')}
            type="button"
          >
            <RotateCcw aria-hidden="true" size={13} />
            <span>{tx('matters.detail.reopen')}</span>
          </button>
        )}
      </div>

      {actionError ? <div className="matter-inline-error" role="alert">{actionError}</div> : null}

      <div className="matter-detail-scroll">
        <section className="matter-detail-section">
          <div className="matter-section-head">
            <span className="ds-mono-label">{tx('matters.label.intent')}</span>
            {originalIntent?.requester ? <span className="ds-mono-label">{originalIntent.requester}</span> : null}
          </div>
          <blockquote className="matter-intent-quote">
            {originalIntent?.raw_quote || tx('matters.detail.noOriginalIntent')}
          </blockquote>
          {originalIntent?.done_criteria?.length ? (
            <div className="matter-criteria">
              <span className="ds-mono-label">{tx('matters.label.doneCriteria')}</span>
              <ul>
                {originalIntent.done_criteria.map((item, idx) => <li key={idx}>{item}</li>)}
              </ul>
            </div>
          ) : null}
          {amendments.length ? (
            <div className="matter-amendments">
              <span className="ds-mono-label">{tx('matters.label.amendments')}</span>
              {amendments.map((item) => (
                <div className="matter-amendment-row" key={item.id}>
                  <p>{item.raw_quote}</p>
                  <time>{formatMatterTime(item.created_at)}</time>
                </div>
              ))}
            </div>
          ) : null}
          <form className="matter-amend-form" onSubmit={handleAmend}>
            <input
              aria-label={tx('matters.detail.amendLabel')}
              className="matter-input"
              disabled={busyAction === 'amend'}
              onChange={(e) => setAmendText(e.target.value)}
              placeholder={tx('matters.detail.amendPlaceholder')}
              type="text"
              value={amendText}
            />
            <button
              className="btn btn-secondary btn-sm"
              disabled={busyAction === 'amend' || !amendText.trim()}
              type="submit"
            >
              {busyAction === 'amend' ? <Loader2 aria-hidden="true" className="spin" size={13} /> : <Plus aria-hidden="true" size={13} />}
              <span>{tx('matters.detail.amendSubmit')}</span>
            </button>
          </form>
        </section>

        <MatterDraftList drafts={matter.drafts || []} matterId={matter.id} onChanged={onReload} />

        {issues.length ? (
          <section className="matter-detail-section">
            <div className="matter-section-head">
              <span className="ds-mono-label">{tx('matters.label.linkedTasks')}</span>
              <span className="ds-mono-label">{issues.length}</span>
            </div>
            <div className="matter-issue-list">
              {issues.map((issue) => (
                <button
                  className="matter-issue-row"
                  key={issue.id}
                  onClick={() => navigateTo?.('tasks', `xw:work:issues:${issue.id}`)}
                  type="button"
                >
                  <span className="ds-mono-label">#{issue.id}</span>
                  <span className="matter-issue-title">{issue.title}</span>
                  <span className="ds-mono-label">{String(issue.status || '').toUpperCase()}</span>
                  <ArrowUpRight aria-hidden="true" size={13} />
                </button>
              ))}
            </div>
          </section>
        ) : null}

        <section className="matter-detail-section">
          <button
            className="matter-events-toggle"
            onClick={() => setShowEvents((v) => !v)}
            type="button"
          >
            {showEvents ? <ChevronDown aria-hidden="true" size={13} /> : <ChevronRight aria-hidden="true" size={13} />}
            <span className="ds-mono-label">{tx('matters.label.timeline', { count: events.length })}</span>
          </button>
          {showEvents ? (
            <ul className="matter-event-list">
              {events.map((ev) => (
                <li className="matter-event-row" key={ev.id}>
                  <span className="ds-mono-label">{['owner_progress', 'owner_replied'].includes(ev.kind) ? tx(`matters.event.${ev.kind}`) : String(ev.kind || '').toUpperCase()}</span>
                  <span className="ds-mono-label">{String(ev.decision_outcome || '').toUpperCase()}</span>
                  {['owner_progress', 'owner_replied'].includes(ev.kind) && typeof ev.payload?.text === 'string'
                    ? <span>{ev.payload.text}</span> : null}
                  <time>{formatMatterTime(ev.created_at)}</time>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      </div>
    </div>
  );
}
