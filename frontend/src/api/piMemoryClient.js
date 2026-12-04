import { authHeader } from './authToken.js';
import { apiUrl, request } from './base.js';
import { ApiError } from './errors.js';
import { tx } from '../i18n/tx.js';

const post = (path, body = {}) => request(path, { method: 'POST', body: JSON.stringify(body) });
const memoryPath = (id, suffix = '') => `/api/pi/memory/${encodeURIComponent(id)}${suffix}`;

export const piMemoryApi = {
  digestCard: () => request('/api/pi/memory/digest-card'),
  batch: ({ action, ids }) => post('/api/pi/memory/batch', { action, ids }),
  create: (memory) => post('/api/pi/memory', memory),
  disable: (id) => post(memoryPath(id, '/disable')),
  forget: (id) => post(memoryPath(id, '/forget')),
  list: (filter = {}) => request(`/api/pi/memory${query(filter)}`),
  sources: (id) => request(memoryPath(id, '/sources')),
  history: (id) => request(memoryPath(id, '/history')),
  pin: (id) => post(memoryPath(id, '/pin')),
  enable: (id) => post(memoryPath(id, '/enable')),
  // TD-4 第 7 节：确认可带编辑后的正文；否决不带正文。
  confirm: (id, { content, expectedRevision } = {}) => post(memoryPath(id, '/confirm'), compact({ content, expected_revision: expectedRevision })),
  reject: (id, { expectedRevision } = {}) => post(memoryPath(id, '/reject'), compact({ expected_revision: expectedRevision })),
  remove: (id) => request(memoryPath(id), { method: 'DELETE' }),
  update: (id, updates) => request(memoryPath(id), {
    method: 'PATCH',
    body: JSON.stringify(updates),
  }),
  // TD-9 第 3.4 节：返回 Markdown 正文（不是 JSON）。
  exportMarkdown: async ({ includeDisabled = false } = {}) => {
    const response = await fetch(apiUrl(`/api/pi/memory/export?format=markdown&include_disabled=${includeDisabled ? 'true' : 'false'}`), {
      headers: { 'X-Codex-Client': 'xuanwu-web', ...authHeader() },
    });
    if (!response.ok) throw new ApiError((await response.text()) || tx('s.api.piMemoryClient.1', { status: response.status }), response.status);
    return response.text();
  },
};

// TD-9 第 4、5 节：导入本机其他 agent 的记忆，只能逐条收进来或忽略。
export const piMemoryImportApi = {
  scan: () => post('/api/pi/memory/import/scan'),
  candidates: (status = 'new') => request(`/api/pi/memory/import/candidates?status=${encodeURIComponent(status)}`),
  accept: (id, edits = {}) => post(`/api/pi/memory/import/candidates/${encodeURIComponent(id)}/accept`, compact(edits)),
  ignore: (id) => post(`/api/pi/memory/import/candidates/${encodeURIComponent(id)}/ignore`),
};

function compact(object) {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== null));
}

function query(filter) {
  const params = new URLSearchParams();
  addParam(params, 'category', filter.category);
  addParam(params, 'authority', filter.authority);
  addParam(params, 'scope', filter.scope);
  addParam(params, 'scope_id', filter.scopeId);
  addParam(params, 'disabled', filter.disabled);
  addParam(params, 'status', filter.status);
  addParam(params, 'hide_imported', filter.hideImported);
  addParam(params, 'q', filter.q);
  addParam(params, 'memory_type', filter.memoryType);
  addParam(params, 'layer', filter.layer);
  addParam(params, 'window', filter.window);
  const text = params.toString();
  return text ? `?${text}` : '';
}

function addParam(params, key, value) {
  if (value === undefined || value === null || value === '') return;
  params.append(key, String(value));
}
