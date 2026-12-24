import { assistantApi } from '../api/assistant.js';
import { eventsApi } from '../api/events.js';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { applyPiConversationActivityEvent, isPiRuntimeEvent, isPiTerminalEvent, isPiTextDeltaEvent, piConversationDetailState, piToolEventActivity, rereadTranscript } from './piChatRuntimeState';
import { appendPiTurnDelta, applyPiTurnTool } from './piChatTurn';

const MESSAGE_READ_DELAY_MS = 120;

export function applyConversationDetail(setters) {
  const { detail, id } = setters;
  const restored = piConversationDetailState(detail, id);
  setters.setTranscript(setters.reread ? (items) => rereadTranscript(items, restored.transcript) : restored.transcript);
  setters.setRunningConversationId(restored.runningConversationId);
  setters.setSending(restored.sending);
  setters.setStopping(false);
}

export function usePiChatRuntime(state, turnManager, readConversations) {
  const {
    setConversations,
    setRunningConversationId,
    setSending,
    setStopping,
    setTranscript,
  } = state;
  const terminalReconcileTimerRef = useRef(0);
  const selectedConversationIdRef = useLatestRef(state.selectedConversationId);
  const runningConversationIdRef = useLatestRef(state.runningConversationId);
  const messageTimerRef = useRef(0);
  // 读对话的这段时间里回合又往前走了，读回来的就是旧的：不能盖掉已经显示的字，回合结束时会再读一次。
  const activityRef = useRef(0);
  const readRef = useRef(0);
  const readTranscript = useCallback(async (id) => {
    const ownsDirectStream = () => turnManager.current()?.conversationId === id;
    if (!id || selectedConversationIdRef.current !== id || ownsDirectStream()) return;
    const activity = activityRef.current;
    const read = ++readRef.current;
    const detail = await assistantApi.getPiConversation(id);
    if (selectedConversationIdRef.current !== id || ownsDirectStream() || activityRef.current !== activity || readRef.current !== read) return;
    applyConversationDetail({
      detail,
      id,
      reread: true,
      setRunningConversationId,
      setSending,
      setStopping,
      setTranscript,
    });
  }, [selectedConversationIdRef, setRunningConversationId, setSending, setStopping, setTranscript, turnManager]);
  // reread：没有回合在跑也重读开着的对话（回到这个页面、断线重连），补上玄武这期间自己发的消息。
  const reconcile = useCallback(async ({ afterChange = false, completedId = '', reread = false } = {}) => {
    try {
      const conversations = await readConversations({ ifStale: !afterChange, afterChange });
      if (!conversations) return;
      const id = selectedConversationIdRef.current;
      if (!id) return;
      const current = conversations.find((conversation) => conversation.id === id);
      if (!reread && current?.runtime_status !== 'running' && runningConversationIdRef.current !== id && completedId !== id) return;
      await readTranscript(id);
    } catch {
      // Background reconciliation is best-effort; the explicit refresh path reports errors.
    }
  }, [
    runningConversationIdRef,
    selectedConversationIdRef,
    readConversations,
    readTranscript,
  ]);
  const subscribe = useCallback(() => {
    let disconnected = false;
    const unsubscribe = eventsApi.subscribeToEvents((event) => {
      if (event?.type === 'app.feed_changed' && event.conversationId) {
        const id = event.conversationId;
        window.clearTimeout(messageTimerRef.current);
        messageTimerRef.current = window.setTimeout(() => readTranscript(id).catch(() => {}), MESSAGE_READ_DELAY_MS);
        return;
      }
      if (event?.type !== 'pi.conversation.event' || !event.conversationId) return;
      setConversations((items) => applyPiConversationActivityEvent(items, event));
      const id = event.conversationId;
      if (selectedConversationIdRef.current !== id) return;
      if (isPiRuntimeEvent(event)) activityRef.current += 1;
      if (turnManager.current()?.conversationId === id) return;
      if (isPiRuntimeEvent(event)) {
        setRunningConversationId(id);
        setSending(true);
      }
      if (isPiTextDeltaEvent(event)) {
        setTranscript((items) => appendPiTurnDelta(items, event.turnId, event.text, id));
      }
      const tool = piToolEventActivity(event);
      if (tool) setTranscript((items) => applyPiTurnTool(items, event.turnId, tool, id));
      if (isPiTerminalEvent(event)) {
        setRunningConversationId('');
        setSending(false);
        setStopping(false);
        window.clearTimeout(terminalReconcileTimerRef.current);
        terminalReconcileTimerRef.current = window.setTimeout(() => reconcile({ afterChange: true, completedId: id }), 120);
      }
    }, () => { disconnected = true; }, () => {
      void reconcile({ afterChange: disconnected, reread: disconnected });
      disconnected = false;
    });
    return () => {
      unsubscribe();
      window.clearTimeout(terminalReconcileTimerRef.current);
      window.clearTimeout(messageTimerRef.current);
    };
  }, [
    readTranscript,
    reconcile,
    selectedConversationIdRef,
    setConversations,
    setRunningConversationId,
    setSending,
    setStopping,
    setTranscript,
    terminalReconcileTimerRef,
    turnManager,
  ]);
  return useMemo(() => ({ reconcile, subscribe }), [reconcile, subscribe]);
}

function useLatestRef(value) {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  }, [value]);
  return ref;
}
