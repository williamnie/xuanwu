import { Inbox, RefreshCw } from 'lucide-react';
import {
  TIER_LABELS, chatBadge, chatPreview, chatTitle, chatTypeLabel, formatMessageTime, sourceLabel, stateView,
} from './messagesModel.js';

// TD-5 2.1 / 2.2：左栏。筛选（来源 · 档位 · 有待处理）+ 会话列表项（spec 5.4）。
export function MessagesChatList({ chats, filters, loading, onFiltersChange, onRefresh, onSelect, selectedId, sources, totalCount }) {
  return (
    <div className="messages-list">
      <header className="messages-list-header">
        <div className="messages-list-title">
          <span className="ds-mono-label">05 MESSAGES</span>
          <h2>消息</h2>
        </div>
        <button aria-label="刷新会话" className="messages-icon-btn" disabled={loading} onClick={onRefresh} title="刷新会话" type="button">
          <RefreshCw className={loading ? 'spin-animation' : ''} size={14} />
        </button>
      </header>
      <MessagesFilters filters={filters} onChange={onFiltersChange} sources={sources} />
      {chats.length === 0 ? (
        <p className="messages-list-empty">{totalCount > 0 ? '没有符合筛选的会话' : '还没有会话'}</p>
      ) : (
        <ul aria-label="会话" className="messages-chat-items">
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

export function MessagesFilters({ filters, onChange, sources }) {
  const update = (key, value) => onChange({ ...filters, [key]: value });
  return (
    <div className="messages-filters" role="group" aria-label="筛选">
      <label className="messages-filter">
        <span className="ds-mono-label">SOURCE</span>
        <select className="form-control" onChange={event => update('source', event.target.value)} value={filters.source}>
          <option value="">全部来源</option>
          {sources.map(source => <option key={source} value={source}>{sourceLabel(source)}</option>)}
        </select>
      </label>
      <label className="messages-filter">
        <span className="ds-mono-label">TIER</span>
        <select className="form-control" onChange={event => update('tier', event.target.value)} value={filters.tier}>
          <option value="">全部档位</option>
          {Object.entries(TIER_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label className="messages-filter-check">
        <input checked={filters.pendingOnly} onChange={event => update('pendingOnly', event.target.checked)} type="checkbox" />
        <span>有待处理</span>
      </label>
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
        <span className="messages-chat-item-title">{chatTitle(chat)}{type ? <small>（{type}）</small> : null}</span>
      </span>
      <span className="messages-chat-item-meta">
        <span>{sourceLabel(chat.source)}</span>
        <span className="messages-chat-item-badge" data-tone={badge.tone}>{badge.text}</span>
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
    ? '来源插件已启用，尚未收到会话。收到消息后，会话和分拣结论会出现在这里。'
    : noneEnabled
      ? '启用钉钉、飞书、Gmail 等来源插件后，会话和分拣结论会出现在这里。'
      : '收到来源消息后，会话和分拣结论会出现在这里。可在来源插件设置中查看启用和运行状态。';
  return (
    <div className="messages-empty">
      <Inbox aria-hidden="true" size={34} />
      <p>还没有来源插件送来的会话</p>
      <small>{description}</small>
      {onOpenPlugins ? <button className="btn btn-secondary" onClick={onOpenPlugins} type="button">{noneEnabled ? '去启用' : '查看来源插件'}</button> : null}
    </div>
  );
}
