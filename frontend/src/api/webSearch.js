import { apiUrl, request } from './base.js';
import { authHeader } from './authToken.js';
import { tx } from '../i18n/tx.js';

const path = '/api/settings/web-search';
export const webSearchApi = {
  get: () => request(path),
  save: ({ enabled, provider, endpoint, api_key }) => request(path, {
    method: 'PUT',
    body: JSON.stringify({ enabled, provider, endpoint, ...(api_key?.trim() ? { api_key: api_key.trim() } : {}) }),
  }),
  // This endpoint returns provider failures as { error }, unlike the shared API's { message }.
  test: async () => {
    const response = await fetch(apiUrl(`${path}/test`), {
      method: 'POST',
      headers: { ...authHeader(), 'X-Codex-Client': 'xuanwu-web' },
    });
    const text = await response.text();
    let data;
    try { data = JSON.parse(text); } catch { data = null; }
    if (!response.ok) throw new Error(data?.error ?? data?.message ?? (text || tx('s.api.webSearch.1', { status: response.status })));
    return data;
  },
};
