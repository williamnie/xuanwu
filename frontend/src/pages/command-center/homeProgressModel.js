import { activeWorkPhase, formatRelativeTime } from './activeWorkModel.js';
import { recentDeliveryDetailRoute } from './recentDeliveriesModel.js';
import { runPhaseLabel } from '../runs/runPhaseLabels.js';

// 待我处理下半部分的纯函数（personal-agent-experience 10.1）。

/** Pi 在做的：每个进行中的任务一行。有正在跑的执行就点进执行记录，否则点进任务。 */
export function progressRows(section, now = new Date()) {
  return (section?.items || []).map(item => {
    const phase = activeWorkPhase(item);
    const running = ['running', 'recovering'].includes(item?.latest_run?.status);
    const waiting = item?.status === 'needs_user';
    const at = item?.latest_run?.progress?.latest?.occurred_at || item?.latest_run?.updated_at || item?.updated_at || '';
    const progress = item?.latest_run?.progress?.latest?.summary || '';
    return {
      key: String(item.id),
      workId: String(item.id),
      runId: item?.latest_run?.id ? String(item.latest_run.id) : '',
      title: item.title || '未命名任务',
      meta: [runPhaseLabel(phase), progress, at ? formatRelativeTime(at, now) : ''].filter(Boolean).join(' · '),
      tone: waiting ? 'warning' : running ? 'running' : 'idle',
    };
  });
}

/** 最近交付压成一行：标题（带 issue 号）和详情路由。 */
export function deliveryLineItems(section) {
  const items = (section?.items || []).slice(0, 3).map(item => ({
    key: String(item.id),
    workId: item.work_id || '',
    title: `${item.issue?.id ? `#${item.issue.id} ` : ''}${item.issue?.title || item.summary || '交付'}`,
    route: recentDeliveryDetailRoute(item),
  }));
  return { items, total: section?.counts?.total ?? items.length };
}

/** 底部一行系统状态：只有要你动手时才变色。 */
export function systemLine({ backendOnline, health, error }) {
  if (backendOnline === false) return { tone: 'error', text: '连不上玄武', detail: '恢复后会自动刷新' };
  const warnings = health?.summary?.warnings || [];
  if (warnings.length) return { tone: 'warning', text: `有 ${warnings.length} 条运行提醒`, detail: warningText(warnings[0]) };
  if (error) return { tone: 'idle', text: '进展暂时读不到', detail: '' };
  return { tone: 'active', text: '系统正常', detail: '' };
}

function warningText(warning) {
  if (!warning) return '';
  if (typeof warning === 'string') return warning;
  return warning.message || warning.summary || warning.code || '';
}
