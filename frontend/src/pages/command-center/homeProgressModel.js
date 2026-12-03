import { activeWorkPhase, formatRelativeTime } from './activeWorkModel.js';
import { recentDeliveryDetailRoute } from './recentDeliveriesModel.js';
import { runPhaseLabel } from '../runs/runPhaseLabels.js';
import { tx } from '../../i18n/tx.js';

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
      title: item.title || tx('s.command-center.homeProgressModel.1'),
      meta: [runPhaseLabel(phase), progress, at ? formatRelativeTime(at, now) : ''].filter(Boolean).join(' · '),
      tone: waiting ? 'warning' : running ? 'running' : 'idle',
    };
  });
}

/** 最近交付：每个任务只留最新一次，带玄武写给你的结果（做了什么、还差什么、要不要你动手）和详情路由。 */
export function deliveryRows(section, now = new Date()) {
  const seen = new Set();
  return (section?.items || []).filter(item => {
    const key = item.work_id || item.id;
    return seen.has(key) ? false : seen.add(key);
  }).slice(0, 3).map(item => ({
    key: String(item.id),
    workId: item.work_id || '',
    title: `${item.issue?.id ? `#${item.issue.id} ` : ''}${item.issue?.title || item.summary || tx('s.command-center.homeProgressModel.2')}`,
    result: item.result || '',
    // 交付后又重新开始的任务不再显示为完成。
    tone: item.status === 'failed' ? 'error' : item.issue?.status === 'done' ? 'success' : 'idle',
    time: item.updated_at ? formatRelativeTime(item.updated_at, now) : '',
    route: recentDeliveryDetailRoute(item),
  }));
}

/** 底部一行系统状态：只有要你动手时才变色。 */
export function systemLine({ backendOnline, health, error }) {
  if (backendOnline === false) return { tone: 'error', text: tx('s.command-center.homeProgressModel.3'), detail: tx('s.command-center.homeProgressModel.4') };
  const warnings = health?.summary?.warnings || [];
  if (warnings.length) return { tone: 'warning', text: tx('s.command-center.homeProgressModel.5', { warningsLength: warnings.length }), detail: warningText(warnings[0]) };
  if (error) return { tone: 'idle', text: tx('s.command-center.homeProgressModel.6'), detail: '' };
  return { tone: 'active', text: tx('s.command-center.homeProgressModel.7'), detail: '' };
}

function warningText(warning) {
  if (!warning) return '';
  if (typeof warning === 'string') return warning;
  return warning.message || warning.summary || warning.code || '';
}
