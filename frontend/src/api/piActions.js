import { request } from './base.js';

// 玄武动作（Action Gate）：按会话读待批动作，并走统一决策入口 /api/pi/actions/:id/decision。
export const piActionsApi = {
  pendingForConversation: (conversationId, options = {}) => request(
    `/api/pi/actions?conversation_id=${encodeURIComponent(conversationId)}&status=pending&limit=20`,
    options,
  ),
  decide: (actionId, decision) => request(`/api/pi/actions/${encodeURIComponent(actionId)}/decision`, {
    method: 'POST',
    body: JSON.stringify({ decision }),
  }),
};
