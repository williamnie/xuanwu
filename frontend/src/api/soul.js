import { request } from './base.js';

// TD-7 第 8 节：Soul 只由用户在页面上写；保存与回滚都带 expected_revision，冲突时后端返回 409。
export const soulApi = {
  get: () => request('/api/pi/soul'),
  save: (content, expectedRevision) => request('/api/pi/soul', {
    method: 'PUT',
    body: JSON.stringify({ content, expected_revision: expectedRevision }),
  }),
  history: () => request('/api/pi/soul/history'),
  revert: (revision, expectedRevision) => request('/api/pi/soul/revert', {
    method: 'POST',
    body: JSON.stringify({ revision, expected_revision: expectedRevision }),
  }),
};
