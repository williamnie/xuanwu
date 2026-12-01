import { useCallback, useEffect, useRef, useState } from 'react';
import { ShieldCheck, ShieldX } from 'lucide-react';
import { piActionsApi } from '../api/piActions.js';
import { eventsApi, isStreamingEvent } from '../api/events.js';
import { message } from '../store/toastStore.js';
import { isPendingActionEvent, pendingActionViews } from './piChatPendingActions.js';
import './command-center/TaskRequestsSection.css';
import { tx } from '../i18n/tx.js';

const ACTIVE_POLL_MS = 3_000;
const IDLE_POLL_MS = 15_000;

/** 本会话里等用户批准的动作（host_shell、MCP 写操作等），直接在输入器上方批，不必去 App 或指挥中心。 */
export function PiChatPendingActions({ conversationId, sending }) {
  const { actions, decide, busyId } = usePendingActions(conversationId, sending);
  if (!conversationId || actions.length === 0) return null;
  return (
    <section className="pi-chat-pending-actions" aria-label={tx('s.PiChatPendingActions.1')}>
      {actions.map(action => <PendingActionCard action={action} busy={busyId === action.id} disabled={Boolean(busyId)} key={action.id} onDecide={decide} />)}
    </section>
  );
}

export function PendingActionCard({ action, busy = false, disabled = false, onDecide }) {
  return (
    <article className="ds-request-card pi-chat-pending-action">
      <span className="dot" aria-hidden="true" />
      <div className="pi-chat-pending-action-content">
        <div className="kind">{action.kind}</div>
        <div className="title">{action.title}</div>
        {action.command ? <code className="pi-chat-pending-action-command">{action.command}</code> : null}
        {action.cwd ? <div className="pi-chat-pending-action-meta"><span className="kind">CWD</span><span>{action.cwd}</span></div> : null}
      </div>
      <div className="actions">
        <button className="btn btn-secondary" disabled={disabled} onClick={() => onDecide?.(action.id, 'reject')} type="button"><ShieldX size={14} />{tx('s.PiChatPendingActions.2')}</button>
        {action.program ? <button className="btn btn-secondary" disabled={disabled} onClick={() => onDecide?.(action.id, 'approve_always')} type="button"><ShieldCheck size={14} />{tx('s.PiChatPendingActions.3')} <span className="pi-chat-pending-action-program">{action.program}</span></button> : null}
        <button className="btn btn-secondary" disabled={disabled} onClick={() => onDecide?.(action.id, 'approve')} type="button"><ShieldCheck size={14} />{busy ? tx('s.PiChatPendingActions.4') : tx('s.PiChatPendingActions.5')}</button>
      </div>
    </article>
  );
}

function usePendingActions(conversationId, sending) {
  const [actions, setActions] = useState([]);
  const [busyId, setBusyId] = useState('');
  const loadingRef = useRef(false);
  const currentRef = useRef(conversationId);
  useEffect(() => { currentRef.current = conversationId; }, [conversationId]);

  const load = useCallback(async () => {
    if (!conversationId || loadingRef.current) return;
    loadingRef.current = true;
    try {
      const rows = await piActionsApi.pendingForConversation(conversationId);
      if (currentRef.current === conversationId) setActions(pendingActionViews(rows));
    } catch {
      // 读失败不打扰对话；下一次轮询或事件会重试。
    } finally {
      loadingRef.current = false;
    }
  }, [conversationId]);

  useEffect(() => {
    setActions([]);
    load();
  }, [load]);

  useEffect(() => {
    if (!conversationId) return undefined;
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, sending ? ACTIVE_POLL_MS : IDLE_POLL_MS);
    return () => window.clearInterval(interval);
  }, [conversationId, load, sending]);

  useEffect(() => {
    let timer = 0;
    const unsubscribe = eventsApi.subscribeToEvents(event => {
      if (timer || isStreamingEvent(event) || !isPendingActionEvent(event)) return;
      timer = window.setTimeout(() => { timer = 0; load(); }, 250);
    });
    return () => { window.clearTimeout(timer); unsubscribe(); };
  }, [load]);

  const decide = useCallback(async (actionId, decision) => {
    if (busyId) return;
    setBusyId(actionId);
    try {
      await piActionsApi.decide(actionId, decision);
      setActions(current => current.filter(action => action.id !== actionId));
    } catch (error) {
      message.error(error?.message || tx('s.PiChatPendingActions.6'));
    } finally {
      setBusyId('');
      load();
    }
  }, [busyId, load]);

  return { actions, busyId, decide };
}
