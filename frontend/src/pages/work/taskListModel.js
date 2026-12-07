import { tx } from '../../i18n/tx.js';
// 任务页四个筛选（方案 5.4）：进行中 = 排队中 + 执行中；待你处理 = 待确认 + 待你处理 + 失败。
// 2026-12-07 加「正在跑」= 只看执行中，执行记录不再单独成页后，用它全局看在跑的活。
export const TASK_SCOPES = [
  { id: 'running', label: tx('s.work.taskListModel.5'), statuses: ['in_progress'] },
  { id: 'active', label: tx('s.work.taskListModel.1'), statuses: ['todo', 'in_progress'] },
  { id: 'attention', label: tx('s.work.taskListModel.2'), statuses: ['triage', 'needs_user', 'failed'] },
  { id: 'done', label: tx('s.work.taskListModel.3'), statuses: ['done'] },
  { id: 'all', label: tx('s.work.taskListModel.4'), statuses: [] },
];

export function scopeCount(scope, counts) {
  if (scope.id === 'all') return counts.total ?? '';
  const values = scope.statuses.map(status => counts[status]);
  return values.every(value => typeof value === 'number') ? values.reduce((sum, value) => sum + value, 0) : '';
}

const scopeById = id => TASK_SCOPES.find(scope => scope.id === id);

export function attentionTaskCount(counts) {
  return scopeCount(scopeById('attention'), counts);
}

export function runningTaskCount(counts) {
  return scopeCount(scopeById('running'), counts);
}

export function defaultTaskScope(counts, filtered = false) {
  if (filtered) return 'all';
  if (scopeCount(scopeById('active'), counts) > 0) return 'active';
  if (attentionTaskCount(counts) > 0) return 'attention';
  return counts.total > 0 ? 'all' : 'active';
}

// 规划模板以 Markdown 标题起头，列表摘要取第一条正文。
export function workGoalSummary(goal) {
  for (const line of String(goal || '').split(/\r?\n/)) {
    const text = line.trim();
    if (!text || /^(?:#{1,6}(?:\s|$)|`{3,}|~{3,}|[-*_]{3,}$)/.test(text)) continue;
    return text.replace(/^(?:>\s*|(?:[-*+]\s+|\d+[.)]\s+)(?:\[[ xX]\]\s*)?)/, '')
      .replace(/!?\[([^\]]*)\]\([^)]+\)/g, '$1').replace(/(\*\*|__|`)(.+?)\1/g, '$2');
  }
  return '';
}
