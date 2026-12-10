import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { eventsApi } from '../../api/events.js';
import { inboxApi } from '../../api/inbox.js';
import { clearNavigationIntent, MESSAGES_CHAT_INTENT, peekNavigationIntent } from '../navigationIntent.js';
import { message as toast } from '../../store/toastStore';
import {
  DEFAULT_FILTERS, chatCounts, chatUpdateFromEvent, filterChats, replaceChat, resolveSelection, tierChangeNotice, triageResultText,
} from './messagesModel.js';
import { tx } from '../../i18n/tx.js';

// 消息页的状态：会话列表、选中会话的详情、自动分拣开关、SSE 刷新（从 Messages.jsx 拆出，页面只管排版）。
export function useMessagesState(narrow) {
  const [chats, setChats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  // 从来源页跳过来时预选会话，分拣复核还带上需要查看的事项。
  const [entry] = useState(() => peekNavigationIntent(MESSAGES_CHAT_INTENT));
  const [selectedId, setSelectedId] = useState(() => Number(entry?.chatId ?? entry) || 0);
  const [reviewId, setReviewId] = useState(() => entry?.reviewId || 0);
  useEffect(() => { clearNavigationIntent(MESSAGES_CHAT_INTENT); }, []);
  const [detail, setDetail] = useState(null);
  const [detailError, setDetailError] = useState('');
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
        setSettingsError(tx('s.messages.useMessagesState.1'));
      }
    }
  }, []);

  const saveAuto = async enabled => {
    if (savingAuto) return;
    ++settingsVersion.current;
    setSavingAuto(true);
    try {
      const saved = await inboxApi.setTriageSettings(enabled);
      if (saved?.archived_chats > 0) toast.info(tx('s.messages.useMessagesState.2', { archived_chats: saved.archived_chats }));
      else if (saved?.archived_chats === 0) toast.success(tx('s.messages.useMessagesState.3'));
    } catch (err) {
      toast.error(err.message || tx('s.messages.useMessagesState.4'));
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
      setError(err.message || tx('s.messages.useMessagesState.5'));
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
      const data = await inboxApi.getChat(id, { reviewId, signal: request.signal });
      if (!request.signal.aborted && selectedRef.current === id) {
        setDetail(data);
        setDetailError('');
      }
    } catch (err) {
      if (!request.signal.aborted && selectedRef.current === id) setDetailError(err.message || tx('s.messages.useMessagesState.6'));
    }
  }, [reviewId]);

  useEffect(() => { void loadChats(); void loadAuto(); }, [loadChats, loadAuto]);

  // 保持选择有效：桌面默认选第一条；窄屏不自动进详情。
  // 选中的会话跟着当前页签：切到"需要你"或"系统通知"时，选中不在这一组里就换成这一组的第一条。
  const visibleChats = useMemo(() => filterChats(chats, filters), [chats, filters]);
  useEffect(() => {
    // 复核可能关联到超出会话列表返回上限的旧会话。
    if (!chats || selectedId === entry?.chatId) return;
    const next = resolveSelection({ chats: visibleChats, selectedId, narrow });
    if (next !== selectedId) setSelectedId(next);
  }, [chats, entry, narrow, selectedId, visibleChats]);

  useEffect(() => {
    setNotice(null);
    setDetailError('');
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
    setDetail(current => (!reviewId && current?.chat?.id === id ? current : null));
    setReviewId(0);
    setSelectedId(id);
  }, [reviewId]);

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
      if (response?.changed?.length) toast.success(tx('s.messages.useMessagesState.7'));
    } catch (err) {
      toast.error(err.message || tx('s.messages.useMessagesState.8'));
    } finally {
      setBusy('');
    }
  };

  const triageNow = async (recent) => {
    if (!selectedId || busy) return;
    setBusy('triage');
    try {
      const response = await inboxApi.triageNow(selectedId, recent);
      toast.success(triageResultText(response) || tx('s.messages.useMessagesState.9'));
      if (selectedRef.current === selectedId) setNotice(null);
      await Promise.all([loadChats({ silent: true }), loadDetail(selectedId)]);
    } catch (err) {
      toast.error(err.message || tx('s.messages.useMessagesState.10'));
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
      toast.error(err.message || tx('s.messages.useMessagesState.11'));
    } finally {
      setBusy('');
    }
  };

  const appendChitchat = async (decision) => {
    if (busy) return;
    setBusy(`decision:${decision.id}`);
    try {
      const response = await inboxApi.appendChitchatRule(decision.id);
      toast.success(response?.appended ? tx('s.messages.useMessagesState.12') : tx('s.messages.useMessagesState.13'));
    } catch (err) {
      toast.error(err.message || tx('s.messages.useMessagesState.14'));
    } finally {
      setBusy('');
    }
  };

  const counts = useMemo(() => chatCounts(chats), [chats]);

  return {
    appendChitchat, autoEnabled, busy, chats, detail, detailError, error, filters, loadAuto, loadChats, loadDetail, loadEarlier, loading, notice, patchChat, reviewId,
    saveAuto, savingAuto, settingsError,
    counts, select, selectedId, setFilters, triageNow, visibleChats,
  };
}
