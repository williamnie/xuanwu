import { Loader2, Square, ArrowUp } from 'lucide-react';
import { tx } from '../../i18n/tx.js';

export function ComposerActions({
  sending,
  running,
  interrupting,
  selectedId,
  canSend,
  hasQueuedMessages,
  followMode,
  onFollowModeChange,
  onStop,
}) {
  const modeSwitch = running && onFollowModeChange && canSend ? (
    <ComposerModeSwitch value={followMode} onChange={onFollowModeChange} disabled={sending || interrupting} />
  ) : null;
  if (running) {
    return (
      <>
        {modeSwitch}
        <button type="button" className="session-composer-circle stop" onClick={onStop} disabled={!selectedId || interrupting} title={interrupting ? tx('s.sessions.SessionComposerActions.1') : tx('s.sessions.SessionComposerActions.2')}>
          {interrupting ? <Loader2 className="animate-spin" size={14} /> : <Square size={14} fill="currentColor" />}
        </button>
      </>
    );
  }
  return (
    <button className="session-composer-circle" disabled={!selectedId || !canSend || sending || interrupting} title={hasQueuedMessages ? tx('s.sessions.SessionComposerActions.3') : tx('s.sessions.SessionComposerActions.4')}>
      {sending ? <Loader2 className="animate-spin" size={14} /> : <ArrowUp size={16} strokeWidth={2} />}
    </button>
  );
}

export function ComposerModeSwitch({ value, onChange, disabled }) {
  return (
    <div className="session-composer-mode-switch" role="group" aria-label={tx('s.sessions.SessionComposerActions.5')}>
      <button
        type="button"
        className={!value ? 'active' : ''}
        disabled={disabled}
        onClick={() => onChange?.(false)}
      >{tx('s.sessions.SessionComposerActions.6')}</button>
      <button
        type="button"
        className={value ? 'active' : ''}
        disabled={disabled}
        onClick={() => onChange?.(true)}
      >{tx('s.sessions.SessionComposerActions.7')}</button>
    </div>
  );
}
