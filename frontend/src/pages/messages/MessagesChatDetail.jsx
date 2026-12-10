import { useLayoutEffect, useRef } from 'react';
import { ArrowLeft, ListFilter } from 'lucide-react';
import {
  TIER_HINTS, TIER_OPTIONS, buildTimeline, chatTitle, chatTypeLabel, conclusionView, decisionActions, detailFacts, formatFactTime,
  formatMessageTime, senderLabel, sourceLabel, splitReason, stateView, tierHint, tierLabel, triageProgress,
} from './messagesModel.js';
import { outcomeMap, outcomeText } from './messagesPiModel.js';
import { PiKnowsPanel, TellPi } from './MessagesPiPanel.jsx';
import { useChatCircle } from './useChatCircle.js';
import ExternalSessionMarkdown from '../external-sessions/ExternalSessionMarkdown.jsx';
import MessageAttachments from './MessageAttachments.jsx';
import { selectProjects, useDataStore } from '../../store/dataStore';
import { tx } from '../../i18n/tx.js';

const BOTTOM_SLACK_PX = 24;

// 打开会话先看最新的消息；人停在底部时新消息跟着走，往上翻历史或加载更早的消息时保持当前位置不跳。
function useTimelineScroll(detail, reviewOnly) {
  const timelineRef = useRef(null);
  const anchor = useRef(null);
  const firstId = detail.messages?.[0]?.id ?? 0;
  useLayoutEffect(() => {
    const el = timelineRef.current;
    if (!el) return;
    const previous = anchor.current;
    if (!previous) el.scrollTop = reviewOnly ? 0 : el.scrollHeight;
    else if (previous.atBottom) el.scrollTop = el.scrollHeight;
    else if (previous.firstId !== firstId) el.scrollTop += el.scrollHeight - previous.height;
    anchor.current = { atBottom: el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_SLACK_PX, firstId, height: el.scrollHeight };
  }, [detail.messages, detail.decisions, firstId, reviewOnly]);
  const onTimelineScroll = (event) => {
    const el = event.currentTarget;
    if (!anchor.current) return;
    anchor.current.atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_SLACK_PX;
    anchor.current.height = el.scrollHeight;
  };
  return { onTimelineScroll, timelineRef };
}

// TD-5 2.1 / 2.2：右栏。头部（会话名 · 来源 · 玄武对这个会话的态度）→ Fact Strip → 时间线（消息 + 结论行，结论写到做了哪一步）
// + 右侧"玄武认识的"（personal-agent-experience 5.4）→ "告诉玄武" → 底部"立即分拣"。
// 本页不放主色实底按钮（spec 0.3）：所有操作 secondary。
export function MessagesChatDetail({
  autoEnabled = false, busy = '', detail, notice = null, onBack, onDecisionAction, onLoadEarlier, onNoticeAction,
  onTierChange, onTriageNow, reviewOnly = false,
}) {
  const chat = detail.chat;
  const projects = useDataStore(selectProjects);
  const projectName = id => projects.find(project => project.id === id)?.name || id;
  const { circle, reload } = useChatCircle(chat.id, detail.decisions);
  const outcomes = outcomeMap(circle);
  const timeline = buildTimeline(detail.messages, detail.decisions);
  const state = stateView(chat.state);
  const type = chatTypeLabel(chat);
  const { onTimelineScroll, timelineRef } = useTimelineScroll(detail, reviewOnly);
  return (
    <div className="messages-detail">
      <header className="messages-detail-header">
        {onBack ? (
          <button aria-label={tx('s.messages.MessagesChatDetail.1')} className="messages-icon-btn" onClick={onBack} title={tx('s.messages.MessagesChatDetail.1')} type="button">
            <ArrowLeft size={14} />
          </button>
        ) : null}
        <div className="messages-detail-title">
          <span className="ds-mono-label">
            {sourceLabel(chat.source)}{type ? ` · ${type}` : ''} · {tierLabel(chat.tier)}
          </span>
          <h3>{chatTitle(chat)}</h3>
        </div>
        {/* 会话不绑定项目：一个会话可以聊好几个项目，项目跟着每件事走（personal-agent-experience 10.3）。 */}
        <div className="messages-detail-controls">
          <label className="messages-filter">
            <span className="ds-mono-label">{tx('s.messages.MessagesChatDetail.2')}</span>
            <select
              aria-describedby={`messages-tier-hint-${chat.id}`}
              className="form-control"
              disabled={busy === 'tier'}
              onChange={event => onTierChange(event.target.value)}
              value={chat.tier?.override || ''}
            >
              {TIER_OPTIONS.map(([value, label]) => (
                <option key={value} value={value}>{value ? label : tx('s.messages.MessagesChatDetail.3', { label, tierLabel: tierLabel(chat.tier) })}</option>
              ))}
            </select>
            <small id={`messages-tier-hint-${chat.id}`}>{TIER_HINTS[chat.tier?.effective] || ''} · {tierHint(chat.tier)}</small>
          </label>
        </div>
      </header>

      <dl className="messages-facts">
        {detailFacts(detail, formatFactTime).map(fact => (
          <div className="messages-fact" key={fact.key}>
            <dt>{fact.label}</dt>
            <dd data-tone={fact.tone || undefined}>
              {fact.key === 'state' ? <span className="status-dot messages-state-dot" data-tone={state.tone} /> : null}
              {fact.value}
            </dd>
          </div>
        ))}
      </dl>

      {notice ? (
        <div className="messages-notice" role="status">
          <span>{notice.text}</span>
          {notice.action ? (
            <button className="btn btn-secondary messages-btn-sm" disabled={busy === 'triage'} onClick={onNoticeAction} type="button">
              {notice.action}
            </button>
          ) : null}
        </div>
      ) : null}
      {['failed', 'waiting_model', 'collecting'].includes(chat.state) && chat.last_error ? <div className="messages-error" role="alert">{chat.last_error}</div> : null}

      <div className="messages-detail-body">
        <div className="messages-timeline" aria-label={tx('s.messages.MessagesChatDetail.4')} onScroll={onTimelineScroll} ref={timelineRef} role="log">
          {detail.has_more ? (
            <button className="messages-load-earlier" disabled={busy === 'earlier'} onClick={onLoadEarlier} type="button">
              {busy === 'earlier' ? tx('s.messages.MessagesChatDetail.5') : tx('s.messages.MessagesChatDetail.6')}
            </button>
          ) : null}
          {timeline.length === 0 ? <p className="messages-list-empty">{tx('s.messages.MessagesChatDetail.7')}</p> : null}
          {timeline.map(item => (item.kind === 'message'
            ? <MessageRow key={item.key} message={item.message} people={detail.people} />
            : <DecisionRow busy={busy} decision={item.decision} key={item.key} onAction={onDecisionAction} outcome={outcomes.get(item.decision.id)} projectName={projectName} />))}
        </div>
        <PiKnowsPanel circle={circle} />
      </div>
      <TellPi chatId={chat.id} onApplied={reload} />

      <footer className="messages-detail-footer">
        <span role="status">{triageProgress(detail, autoEnabled)}</span>
        <button className="btn btn-secondary" disabled={Boolean(busy) || chat.state === 'triaging' || !chat.pending_count} onClick={onTriageNow} type="button">
          <ListFilter size={14} />{busy === 'triage' ? tx('s.messages.MessagesChatDetail.8') : tx('s.messages.MessagesChatDetail.9')}
        </button>
      </footer>
    </div>
  );
}

export function MessageRow({ message, people }) {
  return (
    <article className="messages-message" data-self={message.is_self ? 'true' : undefined}>
      <header>
        <span className="messages-sender">{senderLabel(message, people)}</span>
        {message.origin === 'xuanwu_sent' ? <span className="messages-origin">{tx('s.messages.MessagesChatDetail.10')}</span> : null}
        {message.origin === 'history' ? <span className="messages-origin">{tx('s.messages.MessagesChatDetail.11')}</span> : null}
        <time dateTime={message.occurred_at || undefined}>{formatMessageTime(message.occurred_at)}</time>
      </header>
      {message.content ? <ExternalSessionMarkdown text={message.content} /> : null}
      <MessageAttachments attachments={message.attachments} />
    </article>
  );
}

const REASON_TEXT = new Map(Object.entries({
  chitchat: tx('s.messages.MessagesChatDetail.12'), notification: tx('s.messages.MessagesChatDetail.13'), self_handled: tx('s.messages.MessagesChatDetail.14'), irrelevant: tx('s.messages.MessagesChatDetail.15'),
  invalid_output: tx('s.messages.MessagesChatDetail.16'), not_covered: tx('s.messages.MessagesChatDetail.17'),
}));

export function DecisionRow({ busy = '', decision, localized = false, onAction, outcome = null, projectName = id => id }) {
  const view = conclusionView(decision.conclusion);
  const split = splitReason(decision.reason);
  const reason = decision.purpose || split.text || REASON_TEXT.get(split.code) || view.text;
  return (
    <div className="messages-decision" data-conclusion={decision.conclusion}>
      <span className="messages-pill" data-tone={view.tone}>{view.text}</span>
      {decision.project_id ? <span className="messages-decision-project" title={tx('s.messages.MessagesChatDetail.18')}>{projectName(decision.project_id)}</span> : null}
      <span className="messages-decision-reason">{reason}{outcomeText(outcome, decision.conclusion) ? <span className="messages-decision-outcome"> · {outcomeText(outcome, decision.conclusion)}</span> : null}</span>
      {localized && decision.created_at ? <time dateTime={decision.created_at}>{formatFactTime(decision.created_at)}</time> : null}
      <span className="messages-decision-actions">
        {decisionActions(decision).map(action => (
          <button
            className="messages-link"
            disabled={busy === `decision:${decision.id}`}
            key={action.kind}
            onClick={() => onAction(decision, action.kind)}
            type="button"
          >
            {action.label}
          </button>
        ))}
      </span>
    </div>
  );
}
