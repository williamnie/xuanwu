import { request } from './base.js';
const path = id => `/api/agent-sessions/${encodeURIComponent(id)}`;
export const agentSessionsApi = {
  list: (options = {}) => request('/api/agent-sessions', options),
  recent: (options = {}) => request('/api/agent-sessions/recent', options),
  get: (id, options = {}) => request(path(id), options),
  send: (id, { text, client_message_id }, options = {}) => request(`${path(id)}/messages`, { ...options, method: 'POST', body: JSON.stringify({ text, client_message_id }) }),
  approve: (id, { message_id, approval_id, option }) => request(`${path(id)}/approvals`, { method: 'POST', body: JSON.stringify({ message_id, approval_id, option }) }),
  seen: (id, expected_updated_at) => request(`${path(id)}/seen`, { method: 'POST', body: JSON.stringify({ expected_updated_at }) }),
};
