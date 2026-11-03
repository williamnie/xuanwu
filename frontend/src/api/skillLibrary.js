import { request } from './base.js';

const ROOT = '/api/pi/skill-library';
const post = (path, body) => request(`${ROOT}/${path}`, { method: 'POST', body: JSON.stringify(body) });
export const skillLibraryApi = {
  list: (projectId = '') => request(`${ROOT}${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`),
  detail: key => request(`${ROOT}/${encodeURIComponent(key)}`),
  install: body => post('install', body),
  inspect: source => post('inspect', { source }),
  manage: body => post('manage', body),
  verify: key => post('verify', { key }),
  // TD-8 K3：本机 agent 目录（只读扫描）里的知识型技能候选与导入；只允许本机访问。
  localImportCandidates: (projectId = '') => request(`${ROOT}/local-import${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`),
  localImport: body => post('local-import', body),
};
