import { useState } from 'react';
import { agentSessionsApi } from '../../api/agentSessions.js';
import { message } from '../../store/toastStore.js';
import { tx } from '../../i18n/tx.js';

export default function AgentSessionQuestionCard({ card, navigateTo, onHandled }) {
  const [busy, setBusy] = useState(false);
  if (!card) return null;
  const dismiss = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await agentSessionsApi.seen(card.subject_ref.id, card.updated_at);
      await onHandled?.();
    } catch (error) { message.error(error.message || tx('s.command-center.AgentSessionQuestionCard.1')); }
    finally { setBusy(false); }
  };
  // 玄武转进你会话的续聊也走这里：在跑 / 跑完了只是告知（faint），没送进算失败（error）。
  const tone = card.tone === 'problem' ? 'error' : card.tone === 'run' || card.tone === 'done' ? 'idle' : 'wait';
  const dismissible = (card.secondary ?? [{ decision: 'approve' }]).length > 0;
  return <article className="ds-request-card" data-tone={tone}>
    <span className="dot" aria-hidden="true" />
    <div className="attention-request-content">
      <div className="kind">{card.label}</div>
      <div className="title">{card.headline}</div>
      {card.body ? <div className="detail">{card.body}</div> : null}
      {card.source ? <div className="kind">{card.source}</div> : null}
    </div>
    <div className="actions">
      <button className="btn btn-secondary" onClick={() => navigateTo?.('runs', null, '', '', { externalSessionId: card.subject_ref.id })} type="button">{tx('s.command-center.AgentSessionQuestionCard.2')}</button>
      {dismissible ? <button className="btn btn-secondary" disabled={busy} onClick={dismiss} type="button">{busy ? tx('s.command-center.AgentSessionQuestionCard.3') : tx('s.command-center.AgentSessionQuestionCard.4')}</button> : null}
    </div>
  </article>;
}
