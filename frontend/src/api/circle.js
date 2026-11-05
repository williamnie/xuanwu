import { request } from './base.js';

// 圈子（docs/design/personal-agent-experience.md 5.3）。
const post = (path, body = {}) => request(path, { method: 'POST', body: JSON.stringify(body) });

export const circleApi = {
  projects: () => request('/api/circle/projects'),
  draftAll: () => post('/api/circle/projects/draft-all'),
  confirmGuesses: id => post(`/api/circle/projects/${encodeURIComponent(id)}/confirm-guesses`),
  people: () => request('/api/circle/people'),
};
