import { fetchBlob, request } from './base.js';

// TD-1 11.3 / TD-5 第 2、4 节：消息页（会话列表、详情、档位、项目绑定、立即分拣、闲聊规则）与插件详情的人的档位。
const chatPath = id => `/api/pi/inbox/chats/${encodeURIComponent(id)}`;

export const inboxApi = {
  // 消息附件（personal-agent-experience 10.4）：没缓存时由中心经来源插件取一次。
  attachment: (ref, { download = false } = {}) => fetchBlob(`/api/pi/inbox/attachments/${encodeURIComponent(ref)}${download ? '?download=1' : ''}`),
  getTriageSettings: () => request('/api/pi/inbox/triage-settings'),
  setTriageSettings: enabled => request('/api/pi/inbox/triage-settings', {
    method: 'PUT', body: JSON.stringify({ enabled }),
  }),
  listChats: ({ source = '', state = '', limit = 0 } = {}) => {
    const params = new URLSearchParams();
    if (source) params.set('source', source);
    if (state) params.set('state', state);
    if (limit) params.set('limit', String(limit));
    const query = params.toString();
    return request(`/api/pi/inbox/chats${query ? `?${query}` : ''}`);
  },
  getChat: (id, { before = 0, limit = 0, reviewId = 0, signal } = {}) => {
    const params = new URLSearchParams();
    if (before) params.set('before', String(before));
    if (limit) params.set('limit', String(limit));
    if (reviewId) params.set('review', String(reviewId));
    const query = params.toString();
    return request(`${chatPath(id)}${query ? `?${query}` : ''}`, { signal });
  },
  listPeople: (source, limit = 0) => {
    const params = new URLSearchParams({ source });
    if (limit) params.set('limit', String(limit));
    return request(`/api/pi/inbox/people?${params}`);
  },
  updatePerson: (id, tier) => request(`/api/pi/inbox/people/${encodeURIComponent(id)}`, {
    method: 'PATCH', body: JSON.stringify({ tier }),
  }),
  updateChat: (id, patch) => request(chatPath(id), { method: 'PATCH', body: JSON.stringify(patch) }),
  triageNow: (id, recent = 0) => request(`${chatPath(id)}/triage`, {
    method: 'POST',
    body: JSON.stringify(recent > 0 ? { recent } : {}),
  }),
  appendChitchatRule: (decisionId, senderKey = '') => request(
    `/api/pi/inbox/decisions/${encodeURIComponent(decisionId)}/chitchat-rule`,
    { method: 'POST', body: JSON.stringify(senderKey ? { sender_key: senderKey } : {}) },
  ),
  // TD-5 第 7 节：处理记录 · 分拣调试（run 的输入 / 输出 / 校验 / token）与"判断错了"标注。
  listTriageRuns: ({ chatId = '', status = '', annotated = '', before = 0, limit = 0 } = {}) => {
    const params = new URLSearchParams();
    if (chatId) params.set('chat_id', String(chatId));
    if (status) params.set('status', status);
    if (annotated) params.set('annotated', annotated);
    if (before) params.set('before', String(before));
    if (limit) params.set('limit', String(limit));
    const query = params.toString();
    return request(`/api/pi/inbox/triage-runs${query ? `?${query}` : ''}`);
  },
  getTriageRun: id => request(`/api/pi/inbox/triage-runs/${encodeURIComponent(id)}`),
  saveTriageAnnotation: (id, payload) => request(`/api/pi/inbox/triage-runs/${encodeURIComponent(id)}/annotation`, {
    method: 'PUT', body: JSON.stringify(payload),
  }),
  removeTriageAnnotation: id => request(`/api/pi/inbox/triage-runs/${encodeURIComponent(id)}/annotation`, { method: 'DELETE' }),
  exportTriageAnnotations: () => request('/api/pi/inbox/triage-annotations'),
};
