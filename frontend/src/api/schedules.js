import { request } from './base.js';

const path = (id, suffix = '') => `/api/schedules/${encodeURIComponent(id)}${suffix}`;
const post = (url, payload) => request(url, { method: 'POST', body: JSON.stringify(payload || {}) });

// 定时任务：只决定「什么时候」，执行内容一律是 Issue（提醒除外）。
export const schedulesApi = {
  list: ({ includeArchived = false, issueId = 0, kind = '', projectId = '' } = {}) => {
    const params = new URLSearchParams();
    if (includeArchived) params.set('include_archived', '1');
    if (issueId) params.set('issue_id', String(issueId));
    if (kind) params.set('kind', kind);
    if (projectId) params.set('project_id', projectId);
    const query = params.toString();
    return request(`/api/schedules${query ? `?${query}` : ''}`);
  },
  detail: (id) => request(path(id)),
  scheduleIssue: (payload) => post('/api/schedules/issue-once', payload),
  createRecurring: (payload) => post('/api/schedules/recurring', payload),
  update: (id, payload) => request(path(id), { method: 'PATCH', body: JSON.stringify(payload) }),
  setStatus: (id, status) => post(path(id, '/status'), { status }),
  runNow: (id) => post(path(id, '/run-now')),
};
