export function createPiChatTurnManager() {
  let current = null;
  return {
    begin(conversationId) {
      cancelCurrent('replaced');
      current = {
        cancelReason: '',
        controller: new AbortController(),
        conversationId,
        ignored: false,
      };
      return current;
    },
    cancel: cancelCurrent,
    current: () => current,
    finish(turn) {
      if (current !== turn) return false;
      current = null;
      return true;
    },
    isCurrent: (turn) => current === turn && !turn.ignored,
  };

  function cancelCurrent(reason = 'cancelled') {
    const turn = current;
    if (!turn) return null;
    turn.cancelReason = reason;
    turn.ignored = true;
    current = null;
    turn.controller.abort();
    return turn;
  }
}

export function appendPiTurnDelta(items, turnId, delta, conversationId) {
  const text = String(delta || '');
  const id = `pi-turn-${String(turnId || '').trim()}`;
  if (!text || id === 'pi-turn-') return Array.isArray(items) ? items : [];
  const current = Array.isArray(items) ? items : [];
  let updated = false;
  const next = current.map((item) => {
    if (item.id !== id) return item;
    updated = true;
    return { ...item, text: `${item.text || ''}${text}` };
  });
  if (updated) return next;
  return [...current, {
    id,
    role: 'assistant',
    text,
    meta: {
      conversation_id: conversationId,
      live: true,
      turn_id: turnId,
    },
  }];
}

export function replacePiTurnText(items, turnId, text, conversationId, tools = []) {
  const value = String(text || '');
  const id = `pi-turn-${String(turnId || '').trim()}`;
  const current = Array.isArray(items) ? items : [];
  if ((!value && !tools.length) || id === 'pi-turn-') return current;
  const liveItem = {
    id,
    role: 'assistant',
    text: value,
    ...(tools.length ? { tools } : {}),
    meta: {
      conversation_id: conversationId,
      live: true,
      turn_id: turnId,
    },
  };
  const index = current.findIndex((item) => item.id === id);
  if (index === -1) return [...current, liveItem];
  return current.map((item, itemIndex) => itemIndex === index ? { ...item, ...liveItem } : item);
}

export async function hydrateCompletedPiTurn(options) {
  const detail = await options.getConversation(options.conversationId);
  if (!options.isCurrent()) return false;
  options.onHydrated(detail);
  return true;
}

/** 把一条工具开始 / 结束合进本回合的实时回复；还没出字时先建一条空的实时回复承载执行摘要。 */
export function applyPiTurnTool(items, turnId, tool, conversationId) {
  const id = `pi-turn-${String(turnId || '').trim()}`;
  const current = Array.isArray(items) ? items : [];
  if (id === 'pi-turn-' || !tool?.id) return current;
  const index = current.findIndex((item) => item.id === id);
  const base = index === -1 ? {
    id,
    role: 'assistant',
    text: '',
    meta: { conversation_id: conversationId, live: true, turn_id: turnId },
  } : current[index];
  const next = { ...base, tools: mergeToolActivity(base.tools || [], tool) };
  if (index === -1) return [...current, next];
  return current.map((item, itemIndex) => itemIndex === index ? next : item);
}

export function mergeToolActivity(list, tool) {
  const index = list.findIndex((item) => item.id === tool.id);
  if (index === -1) return [...list, { id: tool.id, name: tool.name || '', label: tool.label || '', state: tool.state || 'running' }];
  return list.map((item, itemIndex) => itemIndex === index
    ? { ...item, state: tool.state || item.state, label: item.label || tool.label || '' }
    : item);
}
