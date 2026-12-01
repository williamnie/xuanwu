import { Loader2 } from 'lucide-react';
import { tx } from '../../i18n/tx.js';

export function InterruptStatus({ interruptState, selectedId }) {
  if (!interruptState || interruptState.sessionId !== selectedId) return null;
  return (
    <div className={`session-interrupt-status ${interruptState.tone || 'info'}`} role="status">
      {interruptState.status === 'pending' && <Loader2 className="animate-spin" size={14} />}
      <span>{interruptState.text}</span>
    </div>
  );
}

export function QueueStatus({ queuedMessages, onCancel, onRetry }) {
  if (queuedMessages.length === 0) return null;
  return (
    <div className="session-message-queue-panel">
      {queuedMessages.length > 0 && (
        <ol className="session-message-queue-list" aria-label={tx('s.sessions.SessionComposerStatus.1')}>
          {queuedMessages.map((item, index) => (
            <li key={item.id} className={`session-message-queue-item ${item.status}`}>
              <div className="session-message-queue-main">
                <span className="session-message-queue-badge">{queueStatusLabel(item.status, index)}</span>
                <span className="session-message-queue-text">{queueMessagePreview(item)}</span>
                {item.error && <span className="session-message-queue-error">{item.error}</span>}
              </div>
              <div className="session-message-queue-actions">
                {item.status === 'failed' && (
                  <button type="button" onClick={() => onRetry?.(item.id)}>{tx('s.sessions.SessionComposerStatus.2')}</button>
                )}
                <button type="button" onClick={() => onCancel?.(item.id)}>{tx('s.sessions.SessionComposerStatus.3')}</button>
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function queueMessagePreview(item) {
  const text = String(item?.prompt || '').trim();
  if (text) return text;
  const refs = Array.isArray(item?.references) ? item.references : [];
  return refs.length ? tx('s.sessions.SessionComposerStatus.4', { refsLength: refs.length }) : '';
}

function queueStatusLabel(status, index) {
  if (status === 'sending') return tx('s.sessions.SessionComposerStatus.5');
  if (status === 'failed') return tx('s.sessions.SessionComposerStatus.6');
  return tx('s.sessions.SessionComposerStatus.7', { value: index + 1 });
}
