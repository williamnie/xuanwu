import { useEffect, useState } from 'react';
import { sourcePluginsApi } from '../../api/sourcePlugins.js';
import { PanelLoader } from '../../components/TurtleLoader';
import { MessagesChatDetail } from './MessagesChatDetail.jsx';
import { MessagesChatList, MessagesEmpty } from './MessagesChatList.jsx';
import { NARROW_QUERY, RECENT_TRIAGE_COUNT, paneMode } from './messagesModel.js';
import { useMessagesState } from './useMessagesState.js';
import './Messages.css';
import { tx } from '../../i18n/tx.js';

// TD-5 第 2 节：消息页（路由 messages）。桌面两栏；760px 以下单列，先列表，点进详情，头部带返回。
export default function Messages({ navigateTo }) {
  const narrow = useNarrowViewport();
  const state = useMessagesState(narrow);
  const mode = paneMode({ narrow, selectedId: state.selectedId });

  if (state.loading && !state.chats) return <PanelLoader label={tx('s.messages.Messages.1')} />;
  if (!state.chats) {
    return (
      <div className="messages-page-error" role="alert">
        <span>{state.error || tx('s.messages.Messages.2')}</span>
        <button className="btn btn-secondary" onClick={() => state.loadChats()} type="button">{tx('s.messages.Messages.3')}</button>
      </div>
    );
  }
  const autoControl = (
    <div className="messages-auto">
      <label className="messages-filter-check">
        <input type="checkbox" role="switch" checked={state.autoEnabled === true}
          disabled={state.autoEnabled === null || state.savingAuto} onChange={event => state.saveAuto(event.target.checked)} />
        <span>{tx('s.messages.Messages.4')}</span>
      </label>
      {state.settingsError ? (
        <span role="alert">{state.settingsError} <button className="messages-link" type="button" onClick={state.loadAuto}>{tx('s.messages.Messages.3')}</button></span>
      ) : (
        <span>{state.autoEnabled === null ? tx('s.messages.Messages.5') : tx('s.messages.Messages.6')}</span>
      )}
    </div>
  );
  if (state.chats.length === 0 && !state.selectedId) return <div className="messages-page">{autoControl}<MessagesEmptyState onOpenPlugins={() => navigateTo('settings', null, '', '', { settingsSection: 'plugins' })} /></div>;

  const onDecisionAction = (decision, kind) => {
    if (kind === 'chitchat') void state.appendChitchat(decision);
    else if (kind === 'open-inbox') navigateTo('inbox');
    else if (kind === 'open-memory') navigateTo('settings', null, '', '', { settingsSection: 'advanced:memory' });
  };

  const openFullChat = () => state.select(state.selectedId);
  const reviewNotice = state.reviewId ? {
    text: state.detail?.messages?.length ? tx('inbox.reviewInstructions') : tx('inbox.reviewMessagesMissing'),
    action: tx('inbox.showFullChat'),
  } : null;
  return (
    <MessagesLayout
      autoControl={autoControl}
      detail={state.detail && state.detail.chat.id === state.selectedId ? (
        <MessagesChatDetail
          key={`${state.selectedId}:${state.reviewId}`}
          autoEnabled={state.autoEnabled}
          busy={state.busy}
          detail={state.detail}
          notice={reviewNotice || state.notice}
          onBack={mode === 'detail' ? () => state.select(0) : null}
          onDecisionAction={onDecisionAction}
          onLoadEarlier={state.loadEarlier}
          onNoticeAction={reviewNotice ? openFullChat : () => state.triageNow(RECENT_TRIAGE_COUNT)}
          onTierChange={value => state.patchChat('tier', { tier: value || null })}
          onTriageNow={() => state.triageNow(0)}
          reviewOnly={Boolean(state.reviewId)}
        />
      ) : state.detailError ? <div className="messages-page-error" role="alert">
        <span>{state.detailError}</span>
        <button className="btn btn-secondary" onClick={() => state.loadDetail(state.selectedId)} type="button">{tx('s.messages.Messages.3')}</button>
        {state.reviewId ? <button className="btn btn-secondary" onClick={openFullChat} type="button">{tx('inbox.showFullChat')}</button> : null}
      </div> : state.selectedId ? <PanelLoader label={tx('s.messages.Messages.1')} /> : <p className="messages-list-empty">{tx('s.messages.Messages.7')}</p>}
      list={(
        <MessagesChatList
          chats={state.visibleChats}
          filters={state.filters}
          loading={state.loading}
          onFiltersChange={state.setFilters}
          onRefresh={() => state.loadChats()}
          onSelect={state.select}
          selectedId={state.selectedId}
          counts={state.counts}
          totalCount={state.chats.length}
        />
      )}
      mode={mode}
    />
  );
}

// 仅在没有会话时查询插件，启用状态与是否收到消息是两个独立事实。
function MessagesEmptyState({ onOpenPlugins }) {
  const [plugins, setPlugins] = useState(null);
  useEffect(() => {
    let active = true;
    sourcePluginsApi.list().then(data => {
      if (active && Array.isArray(data?.plugins)) setPlugins(data.plugins);
    }).catch(() => {
      // 查询失败保留未知态，不能把失败误报成未启用。
    });
    return () => { active = false; };
  }, []);
  return <MessagesEmpty onOpenPlugins={onOpenPlugins} plugins={plugins} />;
}

/** 两栏 / 单列骨架。单列时只渲染当前那一栏（不依赖 CSS 隐藏），桌面两栏同时渲染。 */
export function MessagesLayout({ autoControl, detail, list, mode }) {
  return (
    <div className="messages-page" data-pane={mode}>
      {autoControl}
      {mode !== 'detail' ? <aside aria-label={tx('s.messages.Messages.8')} className="messages-list-pane">{list}</aside> : null}
      {mode !== 'list' ? <section aria-label={tx('s.messages.Messages.9')} className="messages-detail-pane">{detail}</section> : null}
    </div>
  );
}

function useNarrowViewport() {
  const [narrow, setNarrow] = useState(() => globalThis.matchMedia?.(NARROW_QUERY).matches || false);
  useEffect(() => {
    if (!globalThis.matchMedia) return undefined;
    const query = globalThis.matchMedia(NARROW_QUERY);
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, []);
  return narrow;
}
