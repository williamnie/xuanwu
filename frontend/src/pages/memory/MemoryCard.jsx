import { useState } from 'react';
import { Ban, Check, ExternalLink, FileText, History, Pin, RotateCcw, Save, Trash2, X, XCircle } from 'lucide-react';
import {
  ACTION_LABELS, authorityLabel, canEditContent, categoryLabel, contentDraft, draftChanged, historyRows, isManaged,
  isProjectNote, memoryActions, memoryMeta, needsConfirm, memorySource, originLabel, scopeText, statusOf,
} from './memoryPageModel.js';
import { memorySectionLabel } from './memorySections.js';
import { piMemoryApi } from '../../api/piMemoryClient';
import { tx } from '../../i18n/tx.js';

const ACTION_ICONS = { revoke: RotateCcw, confirm: Check, reject: Ban, save: Save, enable: Check, disable: XCircle, pin: Pin, forget: Trash2 };

/**
 * TD-9 3.2 / 3.3：一张记忆卡片。正文可内联编辑（受管记忆除外）；按钮由 memoryActions 决定，
 * 全部是 secondary（spec 0.3 / 5.8.1：重复卡片操作不放主色实底）。
 */
export function MemoryCard({ busy = '', draft, history, item, onAction, onDraftChange, onOpenSource, onToggleHistory, projects = [] }) {
  const status = statusOf(item);
  const source = memorySource(item);
  const text = typeof draft === 'string' ? draft : contentDraft(item);
  const actions = memoryActions(item);
  const changed = draftChanged(item, text);
  const disabledAll = Boolean(busy);
  return (
    <article className="pi-memory-card" data-status={status.id}>
      <header className="pi-memory-card__head">
        <span className="pi-memory-pill" data-tone={status.tone}>{status.label}</span>
        <span className="pi-memory-pill">{categoryLabel(item)}</span>
        <span className="pi-memory-pill" data-tone={needsConfirm(item) ? 'warning' : 'muted'}>{authorityLabel(item.authority)}</span>
        {isManaged(item) ? <span className="pi-memory-pill" title={tx('s.memory.MemoryCard.1')}>{tx('s.memory.MemoryCard.2')}</span> : null}
        <span className="pi-memory-card__scope">{scopeText(item, projects)}</span>
      </header>
      {canEditContent(item) ? (
        <textarea
          aria-label={tx('s.memory.MemoryCard.3')}
          className="form-control pi-memory-card__content"
          onChange={event => onDraftChange?.(item.id, event.target.value)}
          rows={isProjectNote(item) ? text.split('\n').length + 1 : 2}
          value={text}
        />
      ) : <p className="pi-memory-card__text">{item.content}</p>}
      <dl className="pi-memory-card__facts">
        {source.kind === 'notes' ? null : <div><dt>{tx('s.memory.MemoryCard.4')}</dt><dd><MemorySourceValue onOpenSource={onOpenSource} source={source} /></dd></div>}
        <div><dt>{tx('s.memory.MemoryCard.5')}</dt><dd>{memoryMeta(item).join(' · ')}</dd></div>
      </dl>
      <div className="pi-memory-card__actions">
        {actions.map(action => {
          const Icon = ACTION_ICONS[action];
          const label = action === 'confirm' && changed ? tx('s.memory.MemoryCard.6') : ACTION_LABELS[action];
          const inactive = disabledAll || (action === 'save' && !changed);
          return (
            <button
              className={`btn btn-secondary${action === 'reject' || action === 'forget' ? ' is-danger' : ''}`}
              data-action={action}
              disabled={inactive}
              key={action}
              onClick={() => onAction?.(item, action, text)}
              type="button"
            >
              <Icon size={14} />{busy === `${item.id}:${action}` ? tx('s.memory.MemoryCard.7') : label}
            </button>
          );
        })}
        <button className="btn btn-secondary" data-action="history" disabled={disabledAll} onClick={() => onToggleHistory?.(item)} type="button">
          {history ? <X size={14} /> : <History size={14} />}{history ? tx('s.memory.MemoryCard.8') : tx('s.memory.MemoryCard.9')}
        </button>
      </div>
      {source.kind === 'notes' ? <NoteSources id={item.id} label={source.text} /> : null}
      {history ? <MemoryHistory history={history} /> : null}
    </article>
  );
}

function MemorySourceValue({ onOpenSource, source }) {
  if (source.kind === 'inbox' && source.chatId) {
    return <button className="pi-memory-link" onClick={() => onOpenSource?.(source)} type="button">{source.text}<ExternalLink size={13} /></button>;
  }
  if (source.url) {
    return <a className="pi-memory-link" href={source.url} rel="noreferrer" target="_blank">{source.text}<ExternalLink size={13} /></a>;
  }
  return <span className={source.kind === 'import' ? 'pi-memory-card__path' : undefined}>{source.text}</span>;
}

/** 项目须知的依据：点开才取，按原始笔记列出。 */
function NoteSources({ id, label }) {
  const [state, setState] = useState(null);
  const toggle = async () => {
    if (state) { setState(null); return; }
    setState({ loading: true });
    try { setState({ rows: await piMemoryApi.sources(id) }); }
    catch (err) { setState({ error: err.message || tx('s.memory.MemoryCard.12') }); }
  };
  return (
    <>
      <button aria-expanded={Boolean(state)} className="pi-memory-link pi-memory-sources" onClick={toggle} type="button">
        {state ? <X size={13} /> : <FileText size={13} />}{state ? tx('s.memory.MemoryCard.13') : label}
      </button>
      {state?.loading ? <p className="pi-memory-muted">{tx('s.memory.MemoryCard.10')}</p> : null}
      {state?.error ? <p className="pi-memory-error" role="alert">{state.error}</p> : null}
      {state?.rows ? <NoteSourceList rows={state.rows} /> : null}
    </>
  );
}

export function NoteSourceList({ rows }) {
  return (
    <ol className="pi-memory-history">
      {rows.map(row => (
        <li key={row.id}>
          <span className="pi-memory-history__meta">#{row.id} · {originLabel(row.origin)} · {memorySectionLabel(row.section)}{row.gone ? ` · ${tx('s.memory.MemoryCard.14')}` : ''}</span>
          <span>{row.content}</span>
        </li>
      ))}
    </ol>
  );
}

function MemoryHistory({ history }) {
  if (history.loading) return <p className="pi-memory-muted">{tx('s.memory.MemoryCard.10')}</p>;
  if (history.error) return <p className="pi-memory-error" role="alert">{history.error}</p>;
  const rows = historyRows(history.entries);
  if (rows.length === 0) return <p className="pi-memory-muted">{tx('s.memory.MemoryCard.11')}</p>;
  return (
    <ol className="pi-memory-history">
      {rows.map(row => (
        <li key={row.key}>
          <span className="pi-memory-history__meta">R{row.revision} · {row.operation} · {row.authority} · {row.at}</span>
          <span>{row.content}</span>
        </li>
      ))}
    </ol>
  );
}
