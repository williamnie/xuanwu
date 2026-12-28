import { sortPiConversationsByActivity } from './piChatPresentation.js';
import { replacePiTurnText } from './piChatTurn.js';

export function conversationTranscript(detail) {
  return Array.isArray(detail?.transcript)
    ? detail.transcript.map(normalizeTranscriptItem).filter(Boolean)
    : [];
}

export function piConversationDetailState(detail, id) {
  const running = detail?.runtime_status === 'running';
  let transcript = conversationTranscript(detail);
  if (running) transcript = replacePiTurnText(transcript, detail.active_turn_id, detail.active_text, id, Array.isArray(detail.active_tools) ? detail.active_tools : []);
  return {
    runningConversationId: running ? id : '',
    sending: running,
    transcript,
  };
}

/**
 * 用服务器上的对话替换页面上的。没变化时原样返回，不惊动正在读的人；
 * 没发出去的那句话和它的错误提示服务器上没有，留着，免得主人写的话凭空消失。
 */
export function rereadTranscript(current, server) {
  const items = Array.isArray(current) ? current : [];
  const shown = new Set(items.map((item) => item.id));
  const saved = new Set(server.map((item) => item.id));
  const unsent = items.flatMap((item, index) => {
    if (item.role !== 'error' || !item.meta?.recoverable || saved.has(item.id)) return [];
    const said = items.slice(0, index).findLast((entry) => entry.role === 'user');
    if (!said || saved.has(said.id)) return [];
    const arrived = server.find((entry) => entry.role === 'user' && !shown.has(entry.id) && entry.text === (said.meta?.sentPrompt ?? said.text));
    if (!arrived) return [said, item];
    shown.add(arrived.id);
    return [];
  });
  const next = [...server, ...unsent];
  const same = next.length === items.length && next.every((item, index) => item.id === items[index].id
    && item.role === items[index].role && item.text === items[index].text);
  return same ? items : next;
}

export function applyPiConversationActivityEvent(items, event) {
  const conversations = Array.isArray(items) ? items : [];
  const next = conversations.map((conversation) => {
    if (conversation.id !== event.conversationId) return conversation;
    const terminal = isPiTerminalEvent(event);
    return {
      ...conversation,
      active_turn_id: terminal ? '' : event.turnId || conversation.active_turn_id || '',
      last_activity_at: event.created_at || new Date().toISOString(),
      runtime_status: terminal ? 'idle' : 'running',
    };
  });
  return sortPiConversationsByActivity(next);
}

export function isPiRuntimeEvent(event) {
  return !isPiTerminalEvent(event) && ['agent_start', 'message_start', 'message_update', 'tool_execution_start', 'tool_execution_update', 'tool_execution_end'].includes(event.agent_event_type);
}

export function isPiTerminalEvent(event) {
  return event.agent_event_type === 'agent_end' && event.status !== 'retrying';
}

export function isPiTextDeltaEvent(event) {
  if (event.agent_event_type !== 'message_update' || !event.text) return false;
  try {
    return JSON.parse(event.payload || '{}').assistant_event_type === 'text_delta';
  } catch {
    return false;
  }
}

function normalizeTranscriptItem(item) {
  const role = ['assistant', 'error', 'user'].includes(item?.role) ? item.role : '';
  const text = String(item?.text || '').trim();
  if (!role || !text) return null;
  return {
    created_at: item.created_at || '',
    id: item.id || `${role}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    meta: item.meta || null,
    role,
    text,
    ...(Array.isArray(item.tools) && item.tools.length ? { tools: item.tools } : {}),
  };
}

/** 全局事件流里的工具开始 / 结束（别的端发起的回合），转成与直连流相同的工具记录。 */
export function piToolEventActivity(event) {
  if (event.agent_event_type !== 'tool_execution_start' && event.agent_event_type !== 'tool_execution_end') return null;
  let payload;
  try {
    payload = JSON.parse(event.payload || '{}');
  } catch {
    return null;
  }
  if (!payload.tool_call_id) return null;
  const end = event.agent_event_type === 'tool_execution_end';
  return {
    id: payload.tool_call_id,
    name: payload.tool_name || '',
    label: payload.tool_label || '',
    state: end ? (payload.is_error ? 'error' : 'done') : 'running',
  };
}
