import { tx } from '../../i18n/tx.js';
// 共享展示层：不依赖页面，避免首页与执行页之间循环引用。
export const RUN_PHASE_META = {
  queued: { label: tx('s.runs.runPhaseLabels.1'), tone: 'queued' },
  starting: { label: tx('s.runs.runPhaseLabels.2'), tone: 'running' },
  running: { label: tx('s.runs.runPhaseLabels.3'), tone: 'running' },
  waiting_approval: { label: tx('s.runs.runPhaseLabels.4'), tone: 'waiting' },
  recovering: { label: tx('s.runs.runPhaseLabels.5'), tone: 'recovering' },
  pi_deciding: { label: tx('s.runs.runPhaseLabels.6'), tone: 'verifying' },
  succeeded: { label: tx('s.runs.runPhaseLabels.7'), tone: 'succeeded' },
  failed: { label: tx('s.runs.runPhaseLabels.8'), tone: 'failed' },
  cancelled: { label: tx('s.runs.runPhaseLabels.9'), tone: 'cancelled' },
  interrupted: { label: tx('s.runs.runPhaseLabels.10'), tone: 'waiting' },
  unknown: { label: tx('s.runs.runPhaseLabels.11'), tone: 'unknown' },
};

export function runPhaseLabel(phase) {
  return RUN_PHASE_META[phase]?.label || RUN_PHASE_META.unknown.label;
}
