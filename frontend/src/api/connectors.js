import { request } from './base.js';

export const connectorsApi = {
  getImChannels: () => request('/api/integrations/im/channels'),

  getPiConnectors: () => request('/api/pi/connectors'),

  getPiConnectorDiagnostics: () => request('/api/pi/connectors/diagnostics'),

  testPiConnector: (id) => request(`/api/pi/connectors/${encodeURIComponent(id)}/test-connection`, {
    method: 'POST',
    body: JSON.stringify({ reason: 'Settings integration test' }),
  }),

  revokePiConnectorSecret: (id, secretRef) => request(`/api/pi/connectors/${encodeURIComponent(id)}/revoke`, {
    method: 'POST',
    body: JSON.stringify({ reason: 'Settings integration revoke', secret_ref: secretRef }),
  }),

  getFeishuSettings: () => request('/api/integrations/feishu/settings'),

  discoverFeishuSource: () => request('/api/integrations/feishu/discover-source', {
    method: 'POST',
    body: JSON.stringify({}),
  }),

  updateFeishuSettings: (settings) => request('/api/integrations/feishu/settings', {
    method: 'PUT',
    body: JSON.stringify(settings),
  }),

  getTelegramSettings: () => request('/api/integrations/telegram/settings'),

  updateTelegramSettings: (settings) => request('/api/integrations/telegram/settings', {
    method: 'PUT',
    body: JSON.stringify(settings),
  }),

  testTelegramConnection: () => request('/api/integrations/telegram/test-connection', {
    method: 'POST',
    body: JSON.stringify({}),
  }),

  discoverTelegramSource: (botToken = '') => request('/api/integrations/telegram/discover-source', {
    method: 'POST',
    body: JSON.stringify(botToken ? { bot_token: botToken } : {}),
  }),

  getPiMcpCapabilities: () => request('/api/pi/mcp/capabilities'),

  getPiMcpDiscoverySources: () => request('/api/pi/mcp/discovery/sources'),

  scanPiMcpDiscovery: (payload = {}) => request('/api/pi/mcp/discovery/scan', {
    method: 'POST',
    body: JSON.stringify(payload),
  }),

  getPiMcpDiscoveryResults: () => request('/api/pi/mcp/discovery/results'),

  createPiMcpServer: (server) => request('/api/pi/mcp/servers', {
    method: 'POST',
    body: JSON.stringify(server),
  }),

  patchPiMcpServer: (id, patch) => request(`/api/pi/mcp/servers/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  }),

  deletePiMcpServer: (id) => request(`/api/pi/mcp/servers/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  }),

  introspectPiMcpServer: (id) => request(`/api/pi/mcp/servers/${encodeURIComponent(id)}/introspect`, {
    method: 'POST',
    body: JSON.stringify({}),
  }),

  patchPiMcpCapability: (id, patch) => request(`/api/pi/mcp/capabilities/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  }),

  revokePiMcpApprovalGrant: (id) => request(`/api/pi/mcp/approval-grants/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  }),

  startPiMcpOAuth: (id, redirectOrigin) => request(`/api/pi/mcp/servers/${encodeURIComponent(id)}/oauth/start`, {
    method: 'POST',
    body: JSON.stringify({ redirect_origin: redirectOrigin }),
  }),

  completePiMcpOAuth: (id, redirectedURL) => request(`/api/pi/mcp/servers/${encodeURIComponent(id)}/oauth/complete`, {
    method: 'POST',
    body: JSON.stringify({ redirected_url: redirectedURL }),
  }),

  disconnectPiMcpOAuth: (id) => request(`/api/pi/mcp/servers/${encodeURIComponent(id)}/oauth`, {
    method: 'DELETE',
  }),
};
