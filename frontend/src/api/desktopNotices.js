import { request } from './base.js';

const path = id => `/api/desktop-notices/${encodeURIComponent(id)}`;

// 电脑通知：由中心本机或节点上的玄武弹系统通知，不依赖浏览器的通知权限。
export const desktopNoticesApi = {
  list: () => request('/api/desktop-notices'),
  setEnabled: (id, enabled) => request(path(id), { method: 'PUT', body: JSON.stringify({ enabled }) }),
  test: id => request(`${path(id)}/test`, { method: 'POST', body: JSON.stringify({}) }),
};
