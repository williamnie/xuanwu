import { useState } from 'react';
import { CalendarClock, Check, ListPlus, Pencil, Send, ShieldCheck, Trash2, X } from 'lucide-react';
import { inboxItemsApi } from '../../api/inboxItems.js';
import { message } from '../../store/toastStore.js';
import {
  AUTONOMY_SCOPE_OPTIONS, inboxActionSuccess, inboxCardActions, inboxCardView, proposalExecutionError, replyDraftError,
} from './inboxItemsModel.js';
import './InboxItemCard.css';

const ACTION_ICONS = {
  create_issue: ListPlus, create_cron: CalendarClock, send: Send, edit: Pencil, discard: Trash2, complete: Check, dismiss: X,
  approve: Check, approve_always: ShieldCheck, reject: X, accept: ShieldCheck, decline: X,
};

// TD-5 第 3 节：Inbox 来的回复草稿 / 待办 / 提醒 / triage issue / 放开提示（5.8.1 Request card）。
// 卡片操作统一 secondary；"发送"二次确认；锁定为问的动作不显示"批准，以后同类自动"。
export default function InboxItemCard({ inbox, onCreateIssue, onCreateCron, onHandled, failure }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(inbox?.draft || '');
  const [confirming, setConfirming] = useState(false);
  const [scopeKind, setScopeKind] = useState('chat');
  const [busy, setBusy] = useState('');
  const view = inboxCardView(inbox);
  const actions = inboxCardActions(inbox, { editing });
  const draftError = inbox?.kind === 'reply_draft' ? replyDraftError(text) : '';

  const run = async action => {
    if (busy) return;
    setBusy(action);
    try {
      const result = await submit(inbox, action, { text, scopeKind });
      const executionError = proposalExecutionError(result);
      if (executionError) message.error(executionError);
      else message.success(inboxActionSuccess(inbox.kind, action));
      setConfirming(false);
      await onHandled?.();
    } catch (error) {
      const handled = failure ? failure(error) : { message: error?.message || '操作失败', invalidated: false };
      message.error(handled.message);
      if (handled.invalidated) await onHandled?.();
    } finally {
      setBusy('');
    }
  };

  const select = action => {
    if (action.id === 'create_issue') {
      onCreateIssue(inbox);
      return;
    }
    if (action.id === 'create_cron') {
      onCreateCron(inbox);
      return;
    }
    if (action.id === 'edit') {
      if (editing) setText(inbox.draft || '');
      setEditing(value => !value);
      return;
    }
    if (action.confirm) { setConfirming(true); return; }
    void run(action.id);
  };

  return (
    <article className="ds-request-card inbox-item-card" data-kind={inbox?.kind} data-tone={view.tone}>
      <span className="dot" />
      <div className="inbox-item-content">
        <div className="kind">{view.label}</div>
        <div className="title">{view.title}</div>
        {inbox?.quote ? <blockquote className="inbox-item-quote">{inbox.quote}</blockquote> : null}
        {inbox?.kind === 'reply_draft' ? (
          <label className="inbox-item-field">
            <span className="ds-mono-label">DRAFT</span>
            <textarea
              aria-invalid={Boolean(draftError) || undefined}
              aria-label="回复草稿"
              className="form-control"
              onChange={event => setText(event.target.value)}
              readOnly={!editing}
              rows={3}
              value={text}
            />
            {editing && draftError ? <small className="inbox-item-error">{draftError}</small> : null}
          </label>
        ) : null}
        {view.detail ? <div className="detail">{view.detail}</div> : null}
        {actions.some(action => action.id === 'approve_always') ? (
          <label className="inbox-item-scope">
            <span className="ds-mono-label">SCOPE</span>
            <select aria-label="以后同类自动的范围" className="form-control" disabled={Boolean(busy)} onChange={event => setScopeKind(event.target.value)} value={scopeKind}>
              {AUTONOMY_SCOPE_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
        ) : null}
        {confirming ? (
          <div aria-labelledby={`inbox-send-confirm-${inbox.proposal_id}`} className="inbox-item-confirm" role="alertdialog">
            <span id={`inbox-send-confirm-${inbox.proposal_id}`}>{`确认发送到 ${inbox.chat?.label || '该会话'}？发出后无法撤回。`}</span>
            <div>
              <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => setConfirming(false)} type="button">取消</button>
              <button className="btn btn-secondary" disabled={Boolean(busy) || Boolean(draftError)} onClick={() => run('send')} type="button">
                <Send size={13} />{busy === 'send' ? '发送中…' : '确认发送'}
              </button>
            </div>
          </div>
        ) : null}
      </div>
      <div className="actions">
        {actions.map(action => {
          const Icon = ACTION_ICONS[action.id];
          return (
            <button
              className="btn btn-secondary"
              data-action={action.id}
              disabled={Boolean(busy) || (action.id === 'send' && Boolean(draftError))}
              key={action.id}
              onClick={() => select(action)}
              type="button"
            >
              {Icon ? <Icon size={13} /> : null}{busy === action.id ? '处理中…' : action.label}
            </button>
          );
        })}
      </div>
    </article>
  );
}

function submit(inbox, action, { text, scopeKind }) {
  switch (action) {
    case 'send': return inboxItemsApi.sendReply(inbox.proposal_id, text.trim());
    case 'discard': return inboxItemsApi.discard(inbox.proposal_id);
    case 'approve': return inboxItemsApi.approve(inbox.proposal_id);
    case 'approve_always': return inboxItemsApi.approve(inbox.proposal_id, { always: true, scopeKind });
    case 'reject': return inboxItemsApi.reject(inbox.proposal_id);
    case 'complete': return inboxItemsApi.completeTodo(inbox.attention_item_id);
    case 'dismiss': return inboxItemsApi.dismissTodo(inbox.attention_item_id);
    case 'accept': return inboxItemsApi.respondSuggestion(inbox.rule_id, true);
    case 'decline': return inboxItemsApi.respondSuggestion(inbox.rule_id, false);
    default: return Promise.reject(new Error(`unknown inbox action ${action}`));
  }
}
