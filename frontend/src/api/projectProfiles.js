import { request } from './base.js';

// TD-10：项目名片。
const base = id => `/api/projects/${encodeURIComponent(id)}/profile`;

export const projectProfilesApi = {
  get: id => request(base(id)),
  draft: id => request(`${base(id)}/draft`, { method: 'POST', body: '{}' }),
  edit: (id, field, value) => request(`${base(id)}/fields/${field}`, { method: 'PUT', body: JSON.stringify({ value }) }),
  confirm: (id, field) => request(`${base(id)}/fields/${field}/confirm`, { method: 'POST', body: '{}' }),
  suggestion: (id, field, action) => request(`${base(id)}/fields/${field}/suggestion`, { method: 'POST', body: JSON.stringify({ action }) }),
  discoveredRepos: () => request('/api/project-profiles/discovered-repos'),
};
