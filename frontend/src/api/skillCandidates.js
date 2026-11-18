import { request } from './base.js';

// ADR-XW-0101：候选技能与业务技能。「留下」「删除」就是批准 / 驳回候选提案。
const post = (path, body = {}) => request(path, { method: 'POST', body: JSON.stringify(body) });
const proposalPath = id => `/api/pi/action-proposals/${encodeURIComponent(id)}`;

export const skillCandidatesApi = {
  list: ({ status = '', conversationId = '' } = {}, options = {}) => {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (conversationId) params.set('conversation_id', conversationId);
    const query = params.toString();
    return request(`/api/pi/skill-candidates${query ? `?${query}` : ''}`, options);
  },
  keep: proposalId => post(`${proposalPath(proposalId)}/approve`),
  remove: proposalId => post(`${proposalPath(proposalId)}/reject`, { reason: 'user deleted skill candidate' }),
  restore: id => post(`/api/pi/skill-candidates/${encodeURIComponent(id)}/restore`),
  // 改一下：说一句话，玄武在后台改写这张候选卡（改完卡片版本变化）。
  revise: (id, instruction) => post(`/api/pi/skill-candidates/${encodeURIComponent(id)}/revise`, { instruction }),
  discover: () => post('/api/pi/skill-candidates/discover'),
  settings: () => request('/api/pi/skill-candidates/settings'),
  saveSettings: patch => request('/api/pi/skill-candidates/settings', { method: 'PUT', body: JSON.stringify(patch) }),
  businessSkills: () => request('/api/pi/business-skills'),
  revoke: key => post(`/api/pi/business-skills/${encodeURIComponent(key)}/revoke`, { reason: 'revoked from settings' }),
};
