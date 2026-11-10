import { request } from './base.js';

// TD-6 第 7 节：联系我、用户作息与简报接口。
export const contactApi = {
  getSettings: () => request('/api/pi/contact/settings'),
  saveSettings: settings => request('/api/pi/contact/settings', { method: 'PUT', body: JSON.stringify(settings) }),
  createBinding: () => request('/api/pi/contact/binding', { method: 'POST', body: JSON.stringify({}) }),
  sendTest: text => request('/api/pi/contact/test', { method: 'POST', body: JSON.stringify(text ? { text } : {}) }),
  getSchedule: () => request('/api/pi/schedule'),
  saveSchedule: schedule => request('/api/pi/schedule', { method: 'PUT', body: JSON.stringify(schedule) }),
  listBriefs: (limit = 1, options) => request(`/api/pi/briefs?limit=${encodeURIComponent(limit)}`, options),
  createBrief: () => request('/api/pi/briefs', { method: 'POST', body: JSON.stringify({}) }),
  markBriefRead: id => request(`/api/pi/briefs/${encodeURIComponent(id)}/read`, { method: 'POST', body: JSON.stringify({}) }),
};
