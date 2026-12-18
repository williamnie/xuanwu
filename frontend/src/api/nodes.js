import { request, sharedRead } from './base.js';

export const nodesApi = {
  listNodes: options => sharedRead('/api/nodes', 10_000, options),

  createNode: (name) => request('/api/nodes', {
    method: 'POST',
    body: JSON.stringify({ name }),
  }),

  nativeTerminals: (id) => request(`/api/nodes/${encodeURIComponent(id)}/native-terminals`),

  renameNode: (id, name) => request(`/api/nodes/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ name }),
  }),

  rotateNodeToken: (id) => request(`/api/nodes/${encodeURIComponent(id)}/rotate-token`, {
    method: 'POST',
  }),

  setClaudeMode: (id, mode) => request(`/api/nodes/${encodeURIComponent(id)}/providers/claude/mode`, {
    method: 'PUT',
    body: JSON.stringify({ mode }),
  }),

  herdrInstall: (id) => request(`/api/nodes/${encodeURIComponent(id)}/providers/claude/herdr-install`),

  startHerdrInstall: (id) => request(`/api/nodes/${encodeURIComponent(id)}/providers/claude/herdr-install`, {
    method: 'POST',
    body: '{}',
  }),

  revokeNode: (id) => request(`/api/nodes/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  }),
};
