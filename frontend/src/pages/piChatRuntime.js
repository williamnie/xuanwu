import { assistantApi } from '../api/assistant.js';
import { eventsApi } from '../api/events.js';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { applyPiConversationActivityEvent, isPiRuntimeEvent, isPiTerminalEvent, isPiTextDeltaEvent, piConversationDetailState, piToolEventActivity } from './piChatRuntimeState';
import { appendPiTurnDelta, applyPiTurnTool } from './piChatTurn';

export function applyConversationDetail(setters) {
  const { detail, id } = setters;
  const restored = piConversationDetailState(detail, id);
  setters.setTranscript(restored.transcript);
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
  const reconcile = useCallback(async ({ afterChange = false, completedId = '' } = {}) => {
    try {
      const conversations = await readConversations({ ifStale: !afterChange, afterChange });
      if (!conversations) return;
      const id = selectedConversationIdRef.current;
      if (!id) return;
      const current = conversations.find((conversation) => conversation.id === id);
      const ownsDirectStream = turnManager.current()?.conversationId === id;
      if (ownsDirectStream) return;
      if (current?.runtime_status !== 'running' && runningConversationIdRef.current !== id && completedId !== id) return;
      const detail = await assistantApi.getPiConversation(id);
      if (selectedConversationIdRef.current !== id || turnManager.current()?.conversationId === id) return;
      applyConversationDetail({
        detail,
        id,
        setRunningConversationId,
        setSending,
        setStopping,
        setTranscript,
      });
    } catch {
      // Background reconciliation is best-effort; the explicit refresh path reports errors.
    }
  }, [
    runningConversationIdRef,
    selectedConversationIdRef,
    readConversations,
    setRunningConversationId,
    setSending,
    setStopping,
    setTranscript,
    turnManager,
  ]);
  const subscribe = useCallback(() => {
    let disconnected = false;
    const unsubscribe = eventsApi.subscribeToEvents((event) => {
      if (event?.type !== 'pi.conversation.event' || !event.conversationId) return;
      setConversations((items) => applyPiConversationActivityEvent(items, event));
      const id = event.conversationId;
      if (selectedConversationIdRef.current !== id || turnManager.current()?.conversationId === id) return;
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
      void reconcile({ afterChange: disconnected });
      disconnected = false;
    });
    return () => {
      unsubscribe();
      window.clearTimeout(terminalReconcileTimerRef.current);
    };
  }, [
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
