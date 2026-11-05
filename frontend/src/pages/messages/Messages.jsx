import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { eventsApi } from '../../api/events.js';
import { inboxApi } from '../../api/inbox.js';
import { sourcePluginsApi } from '../../api/sourcePlugins.js';
import { PanelLoader } from '../../components/TurtleLoader';
import { clearNavigationIntent, MESSAGES_CHAT_INTENT, peekNavigationIntent } from '../navigationIntent.js';
import { selectProjects, useDataStore } from '../../store/dataStore';
import { message as toast } from '../../store/toastStore';
import { MessagesChatDetail } from './MessagesChatDetail.jsx';
import { MessagesChatList, MessagesEmpty } from './MessagesChatList.jsx';
import {
  DEFAULT_FILTERS, NARROW_QUERY, RECENT_TRIAGE_COUNT, chatUpdateFromEvent, filterChats, paneMode, replaceChat,
  resolveSelection, sourceOptions, tierChangeNotice, triageResultText,
} from './messagesModel.js';
import './Messages.css';

// TD-5 第 2 节：消息页（路由 messages）。桌面两栏；760px 以下单列，先列表，点进详情，头部带返回。
export default function Messages({ navigateTo }) {
  const projects = useDataStore(selectProjects);
  const narrow = useNarrowViewport();
  const state = useMessagesState(narrow);
  const mode = paneMode({ narrow, selectedId: state.selectedId });

  if (state.loading && !state.chats) return <PanelLoader label="正在读取会话…" />;
  if (!state.chats) {
    return (
      <div className="messages-page-error" role="alert">
        <span>{state.error || '会话暂不可用'}</span>
        <button className="btn btn-secondary" onClick={() => state.loadChats()} type="button">重试</button>
      </div>
    );
  }
  const autoControl = (
    <div className="messages-auto">
      <label className="messages-filter-check">
        <input type="checkbox" role="switch" checked={state.autoEnabled === true}
          disabled={state.autoEnabled === null || state.savingAuto} onChange={event => state.saveAuto(event.target.checked)} />
        <span>自动分拣</span>
      </label>
      {state.settingsError ? (
        <span role="alert">{state.settingsError} <button className="messages-link" type="button" onClick={state.loadAuto}>重试</button></span>
      ) : (
        <span>{state.autoEnabled === null ? '读取中…' : '开启后，自动处理各会话中积压及新到的待分拣消息。'}</span>
      )}
    </div>
  );
  if (state.chats.length === 0) return <div className="messages-page">{autoControl}<MessagesEmptyState onOpenPlugins={() => navigateTo('settings', null, '', '', { settingsSection: 'plugins' })} /></div>;

  const onDecisionAction = (decision, kind) => {
    if (kind === 'chitchat') void state.appendChitchat(decision);
    else if (kind === 'open-inbox') navigateTo('inbox');
    else if (kind === 'open-memory') navigateTo('settings', null, '', '', { settingsSection: 'advanced:memory' });
  };

  return (
    <MessagesLayout
      autoControl={autoControl}
      detail={state.detail && state.detail.chat.id === state.selectedId ? (
        <MessagesChatDetail
          key={state.selectedId}
          autoEnabled={state.autoEnabled}
          busy={state.busy}
          detail={state.detail}
          notice={state.notice}
          onBack={mode === 'detail' ? () => state.select(0) : null}
          onDecisionAction={onDecisionAction}
          onLoadEarlier={state.loadEarlier}
          onNoticeAction={() => state.triageNow(RECENT_TRIAGE_COUNT)}
          onProjectChange={value => state.patchChat('project', { project_id: value || null })}
          onTierChange={value => state.patchChat('tier', { tier: value || null })}
          onTriageNow={() => state.triageNow(0)}
          projects={projects}
        />
      ) : state.selectedId ? <PanelLoader label="正在读取会话…" /> : <p className="messages-list-empty">选一个会话查看消息</p>}
      list={(
        <MessagesChatList
          chats={state.visibleChats}
          filters={state.filters}
          loading={state.loading}
          onFiltersChange={state.setFilters}
          onRefresh={() => state.loadChats()}
          onSelect={state.select}
          selectedId={state.selectedId}
          sources={state.sources}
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
      {mode !== 'detail' ? <aside aria-label="会话列表" className="messages-list-pane">{list}</aside> : null}
      {mode !== 'list' ? <section aria-label="会话详情" className="messages-detail-pane">{detail}</section> : null}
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

function useMessagesState(narrow) {
  const [chats, setChats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  // 从记忆页的来源跳过来时预选那个会话（一次性意图，挂载后清掉）。
  const [selectedId, setSelectedId] = useState(() => Number(peekNavigationIntent(MESSAGES_CHAT_INTENT)) || 0);
  useEffect(() => { clearNavigationIntent(MESSAGES_CHAT_INTENT); }, []);
  const [detail, setDetail] = useState(null);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState(null);
  const [autoEnabled, setAutoEnabled] = useState(null);
  const [savingAuto, setSavingAuto] = useState(false);
  const [settingsError, setSettingsError] = useState('');
  const settingsVersion = useRef(0);
  const detailRequest = useRef(null);
  const selectedRef = useRef(0);

  const loadAuto = useCallback(async () => {
    const version = ++settingsVersion.current;
    try {
      const settings = await inboxApi.getTriageSettings();
      if (version === settingsVersion.current) {
        setAutoEnabled(settings.enabled);
        setSettingsError('');
      }
    } catch {
      if (version === settingsVersion.current) {
        setAutoEnabled(null);
        setSettingsError('无法读取自动分拣设置');
      }
    }
  }, []);

  const saveAuto = async enabled => {
    if (savingAuto) return;
    ++settingsVersion.current;
    setSavingAuto(true);
    try {
      await inboxApi.setTriageSettings(enabled);
    } catch (err) {
      toast.error(err.message || '保存自动分拣设置失败');
    } finally {
      await loadAuto();
      setSavingAuto(false);
    }
  };

  // 先于下面读详情的 effect 同步，异步响应据此丢弃已切走的会话。
  useEffect(() => { selectedRef.current = selectedId; }, [selectedId]);

  const loadChats = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    try {
      const data = await inboxApi.listChats();
      setChats(Array.isArray(data) ? data : []);
      setError('');
    } catch (err) {
      setError(err.message || '读取会话失败');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  const loadDetail = useCallback(async (id) => {
    if (!id || selectedRef.current !== id) return;
    // 状态切换时必须读取新的快照，避免慢请求与完成事件合并后停在「分拣中」。
    detailRequest.current?.abort();
    const request = new AbortController();
    detailRequest.current = request;
    try {
      const data = await inboxApi.getChat(id, { signal: request.signal });
      if (!request.signal.aborted && selectedRef.current === id) setDetail(data);
    } catch (err) {
      if (!request.signal.aborted && selectedRef.current === id) toast.error(err.message || '读取会话详情失败');
    }
  }, []);

  useEffect(() => { void loadChats(); void loadAuto(); }, [loadChats, loadAuto]);

  // 保持选择有效：桌面默认选第一条；窄屏不自动进详情。
  useEffect(() => {
    if (!chats) return;
    const next = resolveSelection({ chats, selectedId, narrow });
    if (next !== selectedId) setSelectedId(next);
  }, [chats, narrow, selectedId]);

  useEffect(() => {
    setNotice(null);
    if (selectedId) void loadDetail(selectedId);
    else setDetail(null);
    return () => detailRequest.current?.abort();
  }, [loadDetail, selectedId]);

  // 实时更新沿用 /api/events 的 SSE（与对话页同一订阅），不新增轮询。
  useEffect(() => {
    let timer = 0;
    const touched = new Set();
    let disconnected = false;
    const unsubscribe = eventsApi.subscribeToEvents(event => {
      if (event?.type === 'inbox.triage_settings_updated') void loadAuto();
      const id = chatUpdateFromEvent(event);
      if (!id) return;
      touched.add(id);
      if (timer) return;
      timer = window.setTimeout(() => {
        timer = 0;
        void loadChats({ silent: true });
        if (touched.has(selectedRef.current)) void loadDetail(selectedRef.current);
        touched.clear();
      }, 250);
    }, () => { disconnected = true; }, () => {
      if (!disconnected) return;
      disconnected = false;
      void loadAuto();
      void loadChats({ silent: true });
      void loadDetail(selectedRef.current);
    });
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [loadAuto, loadChats, loadDetail]);

  const select = useCallback((id) => {
    setDetail(current => (current?.chat?.id === id ? current : null));
    setSelectedId(id);
  }, []);

  const patchChat = async (kind, patch) => {
    if (!selectedId || busy) return;
    setBusy(kind);
    try {
      const response = await inboxApi.updateChat(selectedId, patch);
      if (response?.chat) {
        setChats(current => replaceChat(current, response.chat));
        setDetail(current => (current?.chat?.id === response.chat.id ? { ...current, chat: response.chat } : current));
      }
      if (kind === 'tier') setNotice(tierChangeNotice(response));
      if (response?.changed?.length) toast.success(kind === 'tier' ? '档位已更新' : '项目绑定已更新');
    } catch (err) {
      toast.error(err.message || '保存失败');
    } finally {
      setBusy('');
    }
  };

  const triageNow = async (recent) => {
    if (!selectedId || busy) return;
    setBusy('triage');
    try {
      const response = await inboxApi.triageNow(selectedId, recent);
      toast.success(triageResultText(response) || '已提交');
      if (selectedRef.current === selectedId) setNotice(null);
      await Promise.all([loadChats({ silent: true }), loadDetail(selectedId)]);
    } catch (err) {
      toast.error(err.message || '立即分拣失败');
    } finally {
      setBusy('');
    }
  };

  const loadEarlier = async () => {
    if (!detail?.next_before || busy) return;
    const id = detail.chat.id;
    setBusy('earlier');
    try {
      const older = await inboxApi.getChat(id, { before: detail.next_before });
      if (selectedRef.current !== id) return;
      setDetail(current => ({
        ...current,
        messages: [...(older.messages || []), ...(current.messages || [])],
        has_more: older.has_more,
        next_before: older.next_before,
      }));
    } catch (err) {
      toast.error(err.message || '加载更早的消息失败');
    } finally {
      setBusy('');
    }
  };

  const appendChitchat = async (decision) => {
    if (busy) return;
    setBusy(`decision:${decision.id}`);
    try {
      const response = await inboxApi.appendChitchatRule(decision.id);
      toast.success(response?.appended ? '已加入分拣规则：以后这个人的闲聊不用管' : '分拣规则里已有这一条');
    } catch (err) {
      toast.error(err.message || '追加闲聊规则失败');
    } finally {
      setBusy('');
    }
  };

  const visibleChats = useMemo(() => filterChats(chats, filters), [chats, filters]);
  const sources = useMemo(() => sourceOptions(chats), [chats]);

  return {
    appendChitchat, autoEnabled, busy, chats, detail, error, filters, loadAuto, loadChats, loadEarlier, loading, notice, patchChat,
    saveAuto, savingAuto, settingsError,
    select, selectedId, setFilters, sources, triageNow, visibleChats,
  };
}
