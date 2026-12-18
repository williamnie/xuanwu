import { clearAuthToken } from './authToken.js';
import { request, uploadAttachment, uploadImage } from './base.js';

const SYSTEM_STATUS_TTL_MS = 5_000;
let systemStatusCache = null;
let systemStatusExpiresAt = 0;
let systemStatusRequest = null;

async function getCompactSystemStatus({ force = false } = {}) {
  if (!force && systemStatusCache && Date.now() < systemStatusExpiresAt) return systemStatusCache;
  if (!force && systemStatusRequest) return systemStatusRequest;
  const pending = request('/api/system/status?compact=1');
  systemStatusRequest = pending;
  try {
    const status = await pending;
    systemStatusCache = status;
    systemStatusExpiresAt = Date.now() + SYSTEM_STATUS_TTL_MS;
    return status;
  } finally {
    if (systemStatusRequest === pending) systemStatusRequest = null;
  }
}

export const systemApi = {
  validateAuthToken: () => getCompactSystemStatus(),

  getCoreHealth: ({ signal } = {}) => request('/api/health', { signal }),

  clearAuthToken,

  getAuthTokenStatus: () => request('/api/auth/token'),

  rotateAuthToken: () => request('/api/auth/token/rotate', {
    method: 'POST',
    body: JSON.stringify({ confirm: 'rotate' }),
  }),

  getCodexUsage: (options = 0) => {
    const limit = typeof options === 'number' ? options : Number(options?.limit || 0);
    const compact = typeof options === 'object' && options?.compact === true;
    const refresh = typeof options === 'object' && options?.refresh === true;
    const params = new URLSearchParams();
    if (limit > 0) params.set('limit', String(limit));
    if (compact) params.set('compact', '1');
    if (refresh) params.set('refresh', '1');
    const query = params.size > 0 ? `?${params}` : '';
    return request(`/api/usage/codex${query}`);
  },

  getProviderUsage: (options = {}) => {
    const params = new URLSearchParams();
    if (options?.compact === true) params.set('compact', '1');
    if (options?.refresh === true) params.set('refresh', '1');
    const query = params.size > 0 ? `?${params}` : '';
    return request(`/api/usage/providers${query}`);
  },

  getSystemStatus: (options = {}) => getCompactSystemStatus(options),

  getRunnerSettings: () => request('/api/runner/settings'),

  updateRunnerSettings: (settings) => request('/api/runner/settings', {
    method: 'PUT',
    body: JSON.stringify(settings),
  }),

  getRuntimeDoctor: () => request('/api/system/doctor'),

  getRuntimeLogs: (lines = 120) => request(`/api/system/logs?lines=${encodeURIComponent(lines)}`),

  getReleaseUpdate: ({ refresh = false } = {}) => request(`/api/system/update${refresh ? '?refresh=1' : ''}`),

  startReleaseUpdate: (version) => request('/api/system/update', {
    method: 'POST',
    body: JSON.stringify({ confirm: 'upgrade', version }),
  }),

  executeCommand: (payload) => request('/api/commands', {
    method: 'POST',
    body: JSON.stringify(payload),
  }),

  restartSystem: () => request('/api/system/restart', {
    method: 'POST',
    body: JSON.stringify({}),
  }),

  getCodexModels: () => request('/api/codex/models'),

  getProviders: ({ nodeId = '', projectId = '', ...options } = {}) => {
    const params = new URLSearchParams();
    if (nodeId) params.set('node_id', nodeId);
    if (projectId) params.set('project_id', projectId);
    return request(`/api/providers${params.size ? `?${params}` : ''}`, options);
  },

  getCodeAgents: () => request('/api/code-agents'),

  discoverCodeAgents: () => request('/api/code-agents/discover', {
    method: 'POST',
    body: JSON.stringify({}),
  }),

  setClaudeMode: (mode) => request('/api/code-agents/claude/mode', {
    method: 'PUT',
    body: JSON.stringify({ mode }),
  }),

  herdrInstall: () => request('/api/code-agents/claude/herdr-install'),

  startHerdrInstall: () => request('/api/code-agents/claude/herdr-install', { method: 'POST', body: '{}' }),

  updateCodeAgent: (id, enabled) => request(`/api/code-agents/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ enabled }),
  }),

  getProviderModels: (id, { nodeId = '', ...options } = {}) => request(
    `/api/providers/${encodeURIComponent(id)}/models${nodeId ? `?${new URLSearchParams({ node_id: nodeId })}` : ''}`,
    options,
  ),

  resolveProviderExecutionPolicy: (id, payload) => request(`/api/providers/${encodeURIComponent(id)}/execution-policy/resolve`, {
    method: 'POST',
    body: JSON.stringify(payload),
  }),

  getCapabilities: () => request('/api/capabilities'),

  uploadImage,
  uploadAttachment,
};
