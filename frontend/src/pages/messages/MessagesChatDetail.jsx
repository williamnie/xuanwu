import { useState } from 'react';
import { ArrowLeft, ListFilter } from 'lucide-react';
import {
  TIER_OPTIONS, buildTimeline, chatTitle, chatTypeLabel, conclusionView, decisionActions, detailFacts, formatFactTime,
  formatMessageTime, projectOptions, senderLabel, sourceLabel, stateView, tierHint, tierLabel, triageProgress,
} from './messagesModel.js';

// TD-5 2.1 / 2.2：右栏。头部（会话名 · 来源 · 档位 · 项目）→ Fact Strip → 时间线（消息 + 结论行）→ 底部"立即分拣"。
// 本页不放主色实底按钮（spec 0.3）：所有操作 secondary。
export function MessagesChatDetail({
  autoEnabled = false, busy = '', detail, notice = null, onBack, onDecisionAction, onLoadEarlier, onNoticeAction, onProjectChange,
  onTierChange, onTriageNow, projects,
}) {
  const [showResults, setShowResults] = useState(false);
  const results = (detail.decisions || []).filter(decision => decision.status !== 'superseded');
  const chat = detail.chat;
  const timeline = buildTimeline(detail.messages, detail.decisions);
  const state = stateView(chat.state);
  const type = chatTypeLabel(chat);
  return (
    <div className="messages-detail">
      <header className="messages-detail-header">
        {onBack ? (
          <button aria-label="返回会话列表" className="messages-icon-btn" onClick={onBack} title="返回会话列表" type="button">
            <ArrowLeft size={14} />
          </button>
        ) : null}
        <div className="messages-detail-title">
          <span className="ds-mono-label">
            {sourceLabel(chat.source)}{type ? ` · ${type}` : ''} · {tierLabel(chat.tier)}
          </span>
          <h3>{chatTitle(chat)}</h3>
        </div>
        <div className="messages-detail-controls">
          <label className="messages-filter">
            <span className="ds-mono-label">TIER</span>
            <select
              aria-describedby={`messages-tier-hint-${chat.id}`}
              className="form-control"
              disabled={busy === 'tier'}
              onChange={event => onTierChange(event.target.value)}
              value={chat.tier?.override || ''}
            >
              {TIER_OPTIONS.map(([value, label]) => (
                <option key={value} value={value}>{value ? label : `${label}（${tierLabel(chat.tier)}）`}</option>
              ))}
            </select>
            <small id={`messages-tier-hint-${chat.id}`}>{tierHint(chat.tier)}</small>
          </label>
          <label className="messages-filter">
            <span className="ds-mono-label">PROJECT</span>
            <select
              className="form-control"
              disabled={busy === 'project'}
              onChange={event => onProjectChange(event.target.value)}
              value={chat.project_binding === 'user_bound' ? chat.project_id : ''}
            >
              {projectOptions(projects, chat.project_binding === 'user_bound' ? chat.project_id : '').map(([value, label]) => (
                <option key={value || 'none'} value={value}>{label}</option>
              ))}
            </select>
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

      {showResults ? (
        <section aria-label="分拣结果" className="messages-timeline">
          <h4 className="messages-results-title">分拣结果</h4>
          {results.length === 0 ? <p className="messages-list-empty">还没有分拣结论</p> : null}
          {results.map(decision => <DecisionRow busy={busy} decision={decision} key={decision.id} onAction={onDecisionAction} localized />)}
        </section>
      ) : (
        <div className="messages-timeline" aria-label="消息与分拣结论" role="log">
          {detail.has_more ? (
            <button className="messages-load-earlier" disabled={busy === 'earlier'} onClick={onLoadEarlier} type="button">
              {busy === 'earlier' ? '正在加载…' : '加载更早的消息'}
            </button>
          ) : null}
          {timeline.length === 0 ? <p className="messages-list-empty">这个会话还没有消息</p> : null}
          {timeline.map(item => (item.kind === 'message'
            ? <MessageRow key={item.key} message={item.message} people={detail.people} />
            : <DecisionRow busy={busy} decision={item.decision} key={item.key} onAction={onDecisionAction} />))}
        </div>
      )}

      <footer className="messages-detail-footer">
        <span role="status">{triageProgress(detail, autoEnabled)}</span>
        <button aria-pressed={showResults} className="messages-link" onClick={() => setShowResults(!showResults)} type="button">
          {showResults ? '返回消息' : '查看分拣结果'}
        </button>
        <button className="btn btn-secondary" disabled={Boolean(busy) || chat.state === 'triaging' || !chat.pending_count} onClick={onTriageNow} type="button">
          <ListFilter size={14} />{busy === 'triage' ? '正在安排…' : '立即分拣'}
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
        {message.origin === 'xuanwu_sent' ? <span className="messages-origin">XUANWU SENT</span> : null}
        {message.origin === 'history' ? <span className="messages-origin">HISTORY</span> : null}
        <time dateTime={message.occurred_at || undefined}>{formatMessageTime(message.occurred_at)}</time>
      </header>
      <p>{message.content}</p>
    </article>
  );
}

const REASON_TEXT = new Map(Object.entries({
  chitchat: '闲聊', notification: '通知', self_handled: '本人已处理', irrelevant: '无关消息',
  invalid_output: '模型输出无法解析', not_covered: '模型未给出这条消息的结论',
}));

export function DecisionRow({ busy = '', decision, localized = false, onAction }) {
  const view = conclusionView(decision.conclusion);
  const reason = decision.purpose || REASON_TEXT.get(decision.reason) || decision.reason || view.text;
  return (
    <div className="messages-decision" data-conclusion={decision.conclusion}>
      <span className="messages-pill" data-tone={view.tone}>{localized ? view.text : view.label}</span>
      <span className="messages-decision-reason">{reason}</span>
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
