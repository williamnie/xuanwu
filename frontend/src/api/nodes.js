import { request } from './base.js';

export const nodesApi = {
  listNodes: () => request('/api/nodes'),

  createNode: (name) => request('/api/nodes', {
    method: 'POST',
    body: JSON.stringify({ name }),
  }),

  nativeTerminals: (id) => request(`/api/nodes/${encodeURIComponent(id)}/native-terminals`),

  setClaudeMode: (id, mode) => request(`/api/nodes/${encodeURIComponent(id)}/providers/claude/mode`, {
    method: 'PUT',
    body: JSON.stringify({ mode }),
  }),

  revokeNode: (id) => request(`/api/nodes/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  }),
};
