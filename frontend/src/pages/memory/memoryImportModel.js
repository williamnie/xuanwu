import { tx } from '../../i18n/tx.js';

// 导入页（参照朱雀 ImportMemory）：Codex 的候选绝大多数是"历史任务"回顾，又长又杂；
// 偏好、用户画像、通用技巧这类少而有用，默认先看它们。
export const IMPORT_GROUPS = [
  { id: 'core', label: tx('s.memory.memoryPageModel.34') },
  { id: 'history', label: tx('s.memory.memoryPageModel.35') },
  { id: '', label: tx('s.memory.memoryPageModel.1') },
];

export const DEFAULT_IMPORT_FILTERS = { group: 'core', project: '', q: '' };

/** 正文超过这个长度默认折叠，只显示开头。 */
export const IMPORT_PREVIEW_CHARS = 280;

export function importGroup(candidate) {
  return String(candidate?.section || '').startsWith('历史任务') ? 'history' : 'core';
}

/** `/Users/me/Documents/acme/web-app` → `web-app`；没有项目时为空。 */
export function importProjectName(hint) {
  const clean = String(hint || '').trim().replace(/\/+$/, '');
  return clean ? clean.split('/').pop() : '';
}

/** 候选里出现过的项目，按候选数从多到少；空项目记作"不属于项目"。 */
export function importProjectOptions(candidates) {
  const counts = new Map();
  for (const candidate of candidates || []) {
    const name = importProjectName(candidate.project_hint) || NO_PROJECT;
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => (a[0] === NO_PROJECT) - (b[0] === NO_PROJECT) || b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([id, count]) => ({ id, label: `${id === NO_PROJECT ? tx('s.memory.memoryPageModel.36') : id} · ${count}` }));
}

export const NO_PROJECT = '__none__';

export function importGroupCounts(candidates) {
  const counts = { core: 0, history: 0, '': 0 };
  for (const candidate of candidates || []) {
    counts[importGroup(candidate)] += 1;
    counts[''] += 1;
  }
  return counts;
}

export function filterImportCandidates(candidates, filters = DEFAULT_IMPORT_FILTERS) {
  const q = String(filters.q || '').trim().toLowerCase();
  return (candidates || []).filter(candidate => {
    if (filters.group && importGroup(candidate) !== filters.group) return false;
    if (filters.project) {
      const name = importProjectName(candidate.project_hint) || NO_PROJECT;
      if (name !== filters.project) return false;
    }
    if (!q) return true;
    return [candidate.content, candidate.section, candidate.file, candidate.project_hint]
      .some(value => String(value || '').toLowerCase().includes(q));
  });
}

/** 折叠时只显示开头；返回 { text, clipped }。 */
export function importPreview(content, open = false) {
  const text = String(content || '');
  if (open || text.length <= IMPORT_PREVIEW_CHARS) return { text, clipped: false };
  return { text: `${text.slice(0, IMPORT_PREVIEW_CHARS).trimEnd()}…`, clipped: true };
}
