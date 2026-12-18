import { request } from './base.js';

// TD-2 / TD-5 第 4 节：来源插件设置。secret 只写：响应里只有 secrets.<KEY>.configured。
const pluginPath = id => `/api/source-plugins/${encodeURIComponent(id)}`;
const post = path => request(path, { method: 'POST', body: '{}' });

export const sourcePluginsApi = {
  list: () => request('/api/source-plugins'),
  checks: id => request(`${pluginPath(id)}/checks`),
  install: id => post(`${pluginPath(id)}/install`),
  enable: id => post(`${pluginPath(id)}/enable`),
  disable: id => post(`${pluginPath(id)}/disable`),
  restart: id => post(`${pluginPath(id)}/restart`),
  saveSettings: (id, payload) => request(`${pluginPath(id)}/settings`, { method: 'PUT', body: JSON.stringify(payload) }),
  startLogin: id => post(`${pluginPath(id)}/login`),
  loginStatus: id => request(`${pluginPath(id)}/login`),
  selfCandidates: id => request(`${pluginPath(id)}/self-candidates`),
  cliUpgrade: (id, bin) => request(`${pluginPath(id)}/cli-upgrade`, { method: 'POST', body: JSON.stringify({ bin }) }),
  cliInstall: (id, bin) => request(`${pluginPath(id)}/cli-install`, { method: 'POST', body: JSON.stringify({ bin }) }),
  cliInstallStatus: (id, bin) => request(`${pluginPath(id)}/cli-install?bin=${encodeURIComponent(bin)}`),
  cliUpgradeStatus: (id, bin) => request(`${pluginPath(id)}/cli-upgrade?bin=${encodeURIComponent(bin)}`),
};

// TD-3 第 11 节：放权规则（插件详情"授权"Tab 按来源过滤；设置 · 安全与权限的放权规则表看全部）。
export const autonomyRulesApi = {
  list: ({ source = '' } = {}) => request(`/api/pi/autonomy/rules${source ? `?source=${encodeURIComponent(source)}` : ''}`),
  setMode: (id, mode) => request(`/api/pi/autonomy/rules/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ mode }) }),
  getSettings: () => request('/api/pi/autonomy/settings'),
  saveSettings: settings => request('/api/pi/autonomy/settings', { method: 'PUT', body: JSON.stringify(settings) }),
  listStanding: () => request('/api/pi/standing-instructions'),
  setStandingMode: (id, mode) => request(`/api/pi/standing-instructions/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ mode }) }),
  revokeStanding: id => request(`/api/pi/standing-instructions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  resetAll: () => request('/api/pi/autonomy/reset', { method: 'POST', body: JSON.stringify({ reason: 'user reset all rules to ask' }) }),
};
