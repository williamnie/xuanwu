import { Inbox, RefreshCw } from 'lucide-react';
import {
  CHAT_VIEWS, chatBadge, chatPreview, chatTitle, chatTypeLabel, formatMessageTime, sourceLabel, stateView,
} from './messagesModel.js';
import { tx } from '../../i18n/tx.js';

// 左栏（personal-agent-experience 10.3）：页签 需要你 · 全部 · 系统通知 + 会话列表项（spec 5.4）。
export function MessagesChatList({ chats, counts = {}, filters, loading, onFiltersChange, onRefresh, onSelect, selectedId, totalCount }) {
  return (
    <div className="messages-list">
      <header className="messages-list-header">
        <div className="messages-list-title">
          <h2>{tx('s.messages.MessagesChatList.1')}</h2>
        </div>
        <button aria-label={tx('s.messages.MessagesChatList.2')} className="messages-icon-btn" disabled={loading} onClick={onRefresh} title={tx('s.messages.MessagesChatList.2')} type="button">
          <RefreshCw className={loading ? 'spin-animation' : ''} size={14} />
        </button>
      </header>
      <MessagesViews counts={counts} filters={filters} onChange={onFiltersChange} />
      {filters?.view === 'system' && chats.length ? <p className="messages-list-note">{tx('s.messages.MessagesChatList.3')}</p> : null}
      {chats.length === 0 ? (
        <p className="messages-list-empty">{totalCount === 0 ? tx('s.messages.MessagesChatList.4') : filters?.view === 'needs' ? tx('s.messages.MessagesChatList.5') : tx('s.messages.MessagesChatList.6')}</p>
      ) : (
        <ul aria-label={tx('s.messages.MessagesChatList.7')} className="messages-chat-items">
          {chats.map(chat => (
            <li key={chat.id}>
              <MessagesChatItem active={chat.id === selectedId} chat={chat} onSelect={onSelect} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function MessagesViews({ counts = {}, filters, onChange }) {
  const current = filters?.view || 'all';
  return (
    <div className="messages-views" role="tablist" aria-label={tx('s.messages.MessagesChatList.8')}>
      {CHAT_VIEWS.map(([value, label]) => (
        <button aria-selected={current === value} className={`messages-view${current === value ? ' active' : ''}`} key={value}
          onClick={() => onChange({ ...filters, view: value })} role="tab" type="button">
          {label}{value !== 'all' && counts[value] ? <small>{counts[value]}</small> : null}
        </button>
      ))}
    </div>
  );
}

export function MessagesChatItem({ active, chat, onSelect }) {
  const badge = chatBadge(chat);
  const state = stateView(chat.state);
  const type = chatTypeLabel(chat);
  return (
    <button
      aria-current={active ? 'true' : undefined}
      className={`messages-chat-item${active ? ' active' : ''}`}
      onClick={() => onSelect(chat.id)}
      type="button"
    >
      <span className="messages-chat-item-head">
        <span className="status-dot messages-state-dot" data-tone={state.tone} title={state.label} />
        <span className="messages-chat-item-title">{chatTitle(chat)}{type ? <small>{tx('s.messages.MessagesChatList.9')}{type}{tx('s.messages.MessagesChatList.10')}</small> : null}</span>
      </span>
      <span className="messages-chat-item-meta">
        <span>{sourceLabel(chat.source)}</span>
        {badge.text ? <span className="messages-chat-item-badge" data-tone={badge.tone}>{badge.text}</span> : null}
        <time dateTime={chat.last_message?.occurred_at || chat.last_event_at || undefined}>
          {formatMessageTime(chat.last_message?.occurred_at || chat.last_event_at)}
        </time>
      </span>
      <span className="messages-chat-item-preview">{chatPreview(chat)}</span>
    </button>
  );
}

/** spec 5.9：没有会话不代表来源插件未启用；未知状态使用中性提示。 */
export function MessagesEmpty({ onOpenPlugins, plugins = null }) {
  const hasEnabled = plugins?.some(plugin => plugin.enabled);
  const noneEnabled = plugins !== null && !hasEnabled;
  const description = hasEnabled
    ? tx('s.messages.MessagesChatList.11')
    : noneEnabled
      ? tx('s.messages.MessagesChatList.12')
      : tx('s.messages.MessagesChatList.13');
  return (
    <div className="messages-empty">
      <Inbox aria-hidden="true" size={34} />
      <p>{tx('s.messages.MessagesChatList.14')}</p>
      <small>{description}</small>
      {onOpenPlugins ? <button className="btn btn-secondary" onClick={onOpenPlugins} type="button">{noneEnabled ? tx('s.messages.MessagesChatList.15') : tx('s.messages.MessagesChatList.16')}</button> : null}
    </div>
  );
}
