import { request } from './base.js';

const post = (path, body = {}) => request(path, { method: 'POST', body: JSON.stringify(body) });

export const mattersApi = {
  list: ({ all = false, limit = 150, project } = {}) => {
    const params = new URLSearchParams();
    if (all) params.set('all', '1');
    if (limit) params.set('limit', String(limit));
    if (project !== undefined && project !== null) params.set('project', String(project));
    const query = params.toString();
    return request(`/api/pi/matters${query ? `?${query}` : ''}`);
  },
  get: (id) => request(`/api/pi/matters/${encodeURIComponent(id)}`),
  amend: (id, text) => post(`/api/pi/matters/${encodeURIComponent(id)}/amend`, { text }),
  setStatus: (id, status, reason = '') => post(`/api/pi/matters/${encodeURIComponent(id)}/status`, { status, reason }),
  voidDraft: (id, { entityType, entityId, reason = '' }) => post(
    `/api/pi/matters/${encodeURIComponent(id)}/drafts/void`,
    { entity_type: entityType, entity_id: String(entityId), reason },
  ),
  sendProposalDraft: (proposalId, content) => post(
    `/api/pi/inbox/proposals/${encodeURIComponent(proposalId)}/send`,
    content !== undefined ? { content } : {},
  ),
  approveImReplyDraft: (draftId) => post(`/api/im-reply-drafts/${encodeURIComponent(draftId)}/approve`),
};
