import { useState } from 'react';
import { ArrowLeftRight, Check, CheckCheck, CornerDownRight, ListPlus, ListTodo, MessageCircleQuestion, Pencil, Reply, Send, ShieldCheck, Trash2, X } from 'lucide-react';
import { inboxItemsApi } from '../../api/inboxItems.js';
import { message } from '../../store/toastStore.js';
import {
  inboxActionSuccess, inboxCardActions, inboxCardView, proposalExecutionError, REJECT_NOTE_MAX_LENGTH, REJECT_REASONS,
  rejectReasonError, replyDraftError, switchSessionChoices,
} from './inboxItemsModel.js';
import './InboxItemCard.css';
import { tx } from '../../i18n/tx.js';

const ACTION_ICONS = {
  send: Send, edit: Pencil, discard: Trash2,
  save_todo: ListTodo, approve: Check, edit_issue: Pencil, handled: CheckCheck, reject: X, accept: ShieldCheck, decline: X,
  continue: CornerDownRight, switch_session: ArrowLeftRight, new_issue: ListPlus, done: CheckCheck, later: ListTodo, not_related: X, close: Check, keep: X,
  do: Check, do2: Check, always: ShieldCheck, original: ListPlus, reply: Reply, ask: MessageCircleQuestion, skip: X,
};

// TD-5 第 3 节：Inbox 来的回复草稿 / 提醒 / triage issue / 放开提示（5.8.1 Request card）。
// 卡片操作统一 secondary；"发送"二次确认；"驳回"用 danger 并要选原因（会写成分拣标注、让玄武少提这一类）。
export default function InboxItemCard({ inbox, onCreateIssue, onHandled, failure }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(inbox?.draft || '');
  const [confirming, setConfirming] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [rejectCode, setRejectCode] = useState('');
  const [rejectNote, setRejectNote] = useState('');
  const [switching, setSwitching] = useState(false);
  const [switchTo, setSwitchTo] = useState('');
  const [busy, setBusy] = useState('');
  const sessionOptions = switchSessionChoices(inbox);
  const view = inboxCardView(inbox);
  const actions = inboxCardActions(inbox, { editing });
  const draftError = inbox?.kind === 'reply_draft' ? replyDraftError(text) : '';
  const rejectError = rejecting ? rejectReasonError(rejectCode, rejectNote) : '';

  const run = async action => {
    if (busy) return;
    setBusy(action);
    try {
      const result = await submit(inbox, action, { text, rejectCode, rejectNote: rejectNote.trim() });
      const executionError = proposalExecutionError(result);
      if (executionError) message.error(executionError);
      else if (result?.fallback_reason) message.warning(inboxActionSuccess(inbox.kind, action, result));
      else message.success(inboxActionSuccess(inbox.kind, action, result));
      setConfirming(false);
      setRejecting(false);
      setSwitching(false);
      await onHandled?.();
    } catch (error) {
      const handled = failure ? failure(error) : { message: error?.message || tx('s.command-center.InboxItemCard.1'), invalidated: false };
      message.error(handled.message);
      if (handled.invalidated) await onHandled?.();
    } finally {
      setBusy('');
    }
  };

  const select = action => {
    if (action.id === 'edit_issue') {
      onCreateIssue(inbox);
      return;
    }
    if (action.id === 'edit') {
      if (editing) setText(inbox.draft || '');
      setEditing(value => !value);
      return;
    }
    if (action.id === 'reject') { setRejecting(value => !value); return; }
    if (action.id === 'switch_session') { setSwitching(value => !value); return; }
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
              aria-label={tx('s.command-center.InboxItemCard.2')}
              className="form-control"
              onChange={event => setText(event.target.value)}
              readOnly={!editing}
              rows={3}
              value={text}
            />
            {editing && draftError ? <small className="inbox-item-error">{draftError}</small> : null}
          </label>
        ) : null}
        {inbox?.self_start ? <div className="detail">
          <span className="ds-mono-label">{tx('s.command-center.InboxItemCard.selfStart', { score: inbox.self_start.score })}</span>
          {' · '}{inbox.self_start.reason}
        </div> : null}
        {view.detail ? <div className="detail">{view.detail}</div> : null}
        {inbox?.working ? <div className="detail">{inbox.working}</div> : null}
        {inbox?.session ? <div className="detail">{tx('s.command-center.InboxItemCard.3', { session: inbox.session })}</div> : null}
        {rejecting ? (
          <fieldset className="inbox-item-reject" aria-describedby={`inbox-reject-hint-${inbox.proposal_id}`}>
            <legend className="ds-mono-label">REJECT REASON</legend>
            <small className="inbox-item-reject-hint" id={`inbox-reject-hint-${inbox.proposal_id}`}>{tx('s.command-center.InboxItemCard.4')}</small>
            {REJECT_REASONS.map(reason => (
              <label className="inbox-item-reject-option" key={reason.code}>
                <input
                  checked={rejectCode === reason.code}
                  disabled={Boolean(busy)}
                  name={`inbox-reject-${inbox.proposal_id}`}
                  onChange={() => setRejectCode(reason.code)}
                  type="radio"
                  value={reason.code}
                />
                <span>{reason.label}</span>
              </label>
            ))}
            <input
              aria-label={tx('s.command-center.InboxItemCard.5')}
              className="form-control"
              disabled={Boolean(busy)}
              maxLength={REJECT_NOTE_MAX_LENGTH}
              onChange={event => setRejectNote(event.target.value)}
              placeholder={rejectCode === 'other' ? tx('s.command-center.InboxItemCard.6') : tx('s.command-center.InboxItemCard.7')}
              value={rejectNote}
            />
            {rejectCode && rejectError ? <small className="inbox-item-error">{rejectError}</small> : null}
            <div>
              <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => setRejecting(false)} type="button">{tx('s.command-center.InboxItemCard.8')}</button>
              <button className="btn btn-secondary btn-danger" disabled={Boolean(busy) || Boolean(rejectError)} onClick={() => run('reject')} type="button">
                <X size={13} />{busy === 'reject' ? tx('s.command-center.InboxItemCard.9') : tx('s.command-center.InboxItemCard.10')}
              </button>
            </div>
          </fieldset>
        ) : null}
        {switching ? (
          <fieldset className="inbox-item-reject inbox-item-picker" aria-describedby={`inbox-switch-hint-${inbox.attention_item_id}`}>
            <legend className="ds-mono-label">SWITCH SESSION</legend>
            <small className="inbox-item-reject-hint" id={`inbox-switch-hint-${inbox.attention_item_id}`}>{tx('s.command-center.InboxItemCard.11')}</small>
            {sessionOptions.map(option => (
              <label className="inbox-item-reject-option" key={option.id}>
                <input
                  checked={switchTo === option.id}
                  disabled={Boolean(busy)}
                  name={`inbox-switch-${inbox.attention_item_id}`}
                  onChange={() => setSwitchTo(option.id)}
                  type="radio"
                  value={option.id}
                />
                <span>{option.label}</span>
              </label>
            ))}
            <div>
              <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => setSwitching(false)} type="button">{tx('s.command-center.InboxItemCard.8')}</button>
              <button className="btn btn-secondary" disabled={Boolean(busy) || !switchTo} onClick={() => run(switchTo)} type="button">
                <CornerDownRight size={13} />{busy === switchTo && switchTo ? tx('s.command-center.InboxItemCard.12') : tx('s.command-center.InboxItemCard.13')}
              </button>
            </div>
          </fieldset>
        ) : null}
        {confirming ? (
          <div aria-labelledby={`inbox-send-confirm-${inbox.proposal_id}`} className="inbox-item-confirm" role="alertdialog">
            <span id={`inbox-send-confirm-${inbox.proposal_id}`}>{tx('s.command-center.InboxItemCard.15', { value: inbox.chat?.label || tx('s.command-center.InboxItemCard.14') })}</span>
            <div>
              <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => setConfirming(false)} type="button">{tx('s.command-center.InboxItemCard.8')}</button>
              <button className="btn btn-secondary" disabled={Boolean(busy) || Boolean(draftError)} onClick={() => run('send')} type="button">
                <Send size={13} />{busy === 'send' ? tx('s.command-center.InboxItemCard.12') : tx('s.command-center.InboxItemCard.16')}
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
              aria-expanded={action.id === 'reject' ? rejecting : action.id === 'switch_session' ? switching : undefined}
              className={action.danger ? 'btn btn-secondary btn-danger' : 'btn btn-secondary'}
              data-action={action.id}
              disabled={Boolean(busy) || (action.id === 'send' && Boolean(draftError))}
              key={action.id}
              onClick={() => select(action)}
              type="button"
            >
              {Icon ? <Icon size={13} /> : null}{busy === action.id && action.id !== 'reject' ? tx('s.command-center.InboxItemCard.9') : action.label}
            </button>
          );
        })}
      </div>
    </article>
  );
}

function submit(inbox, action, { text, rejectCode, rejectNote }) {
  if (inbox.kind === 'rule_suggestion') return inboxItemsApi.respondRule(inbox.attention_item_id, action === 'accept');
  if (inbox.kind === 'own_session_link') return inboxItemsApi.respondOwnSessionLink(inbox.attention_item_id, action);
  if (inbox.kind === 'precedent_ask') return inboxItemsApi.respondPrecedentAsk(inbox.attention_item_id, action);
  if (inbox.kind === 'own_session_done') return inboxItemsApi.respondOwnSessionDone(inbox.attention_item_id, action === 'close');
  if (inbox.kind === 'todo_offer') return inboxItemsApi.respondTodoOffer(inbox.attention_item_id, action === 'save_todo');
  switch (action) {
    case 'send': return inboxItemsApi.sendReply(inbox.proposal_id, text.trim());
    case 'discard': return inboxItemsApi.discard(inbox.proposal_id);
    case 'approve': return inboxItemsApi.approve(inbox.proposal_id);
    case 'handled': return inboxItemsApi.markHandled(inbox.proposal_id);
    case 'reject': return inboxItemsApi.reject(inbox.proposal_id, { reasonCode: rejectCode, note: rejectNote });
    case 'accept': return inboxItemsApi.respondSuggestion(inbox.rule_id, true);
    case 'decline': return inboxItemsApi.respondSuggestion(inbox.rule_id, false);
    default: return Promise.reject(new Error(`unknown inbox action ${action}`));
  }
}
