import { RUN_PHASE_META, runPhaseLabel } from '../runs/runPhaseLabels.js';
import { runAvailableActions } from '../runs/runPageModel.js';
import { tx } from '../../i18n/tx.js';

const ACTIVE_WORK_STATUSES = new Set(['todo', 'in_progress', 'needs_user']);

export function activeWorkView(item, runDetail, now = new Date()) {
  const phase = activeWorkPhase(item);
  const progress = item?.latest_run?.progress || {};
  const stalled = progress.stalled || {};
  const progressAt = progress.latest?.occurred_at || progress.updated_at || item?.latest_run?.updated_at || item?.updated_at || '';
  return {
    duration: activeWorkDuration(item, runDetail, now),
    phase,
    phaseLabel: runPhaseLabel(phase),
    progressAt,
    progressText: progress.latest?.summary || progressFallback(phase),
    stalled: Boolean(stalled.detected),
    stalledLabel: stalled.reason === 'waiting_approval' ? tx('s.command-center.activeWorkModel.1') : tx('s.command-center.activeWorkModel.2'),
    tone: (RUN_PHASE_META[phase] || RUN_PHASE_META.unknown).tone,
  };
}

export function activeWorkPhase(item) {
  if (item?.status === 'todo') return 'queued';
  if (item?.status === 'needs_user') return 'waiting_approval';
  if (item?.status === 'in_progress' && item?.latest_run?.ended_at) return 'pi_deciding';
  if (item?.latest_run?.status === 'recovering' || item?.latest_run?.phase === 'recovering') return 'recovering';
  return item?.latest_run?.phase || item?.latest_run?.status || (item?.status === 'in_progress' ? 'starting' : 'unknown');
}

export function activeWorkDuration(item, runDetail, now = new Date()) {
  const fallbackStart = item?.status === 'todo' || item?.status === 'needs_user' ? item?.updated_at : '';
  const start = runDetail?.started_at || fallbackStart;
  const end = runDetail?.ended_at || now;
  const elapsed = timestamp(end) - timestamp(start);
  if (!start || !Number.isFinite(elapsed) || elapsed < 0) return '—';
  return formatDuration(elapsed);
}

export function activeWorkCanPause(item, runDetail) {
  if (!activeWorkHasActiveRun(item) || !runDetail) return false;
  return runAvailableActions(runDetail).interrupt;
}

export function activeWorkHasActiveRun(item) {
  return ['running', 'recovering'].includes(item?.latest_run?.status);
}

export function activeWorkCanStop(item) {
  return ACTIVE_WORK_STATUSES.has(item?.status);
}

export function buildActiveWorkActionPayload(item, action, {
  nonce,
  occurredAt = new Date().toISOString(),
} = {}) {
  const eventNonce = String(nonce || globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`);
  return {
    audit: {
      actor: { id: 'frontend:user', kind: 'user' },
      correlation_id: `command-center:${item?.id || 'unknown'}`,
      event_id: `command-center:${action}:${eventNonce}`,
      occurred_at: occurredAt,
      reason: `Dashboard Active Work requested ${action}`,
    },
    expected_revision: Number(item?.revision || 0),
  };
}

export function formatRelativeTime(value, now = new Date()) {
  const elapsed = timestamp(now) - timestamp(value);
  if (!value || !Number.isFinite(elapsed) || elapsed < 0) return '';
  if (elapsed < 60_000) return tx('s.command-center.activeWorkModel.3');
  if (elapsed < 3_600_000) return tx('s.command-center.activeWorkModel.4', { value: Math.floor(elapsed / 60_000) });
  if (elapsed < 86_400_000) return tx('s.command-center.activeWorkModel.5', { value: Math.floor(elapsed / 3_600_000) });
  return tx('s.command-center.activeWorkModel.6', { value: Math.floor(elapsed / 86_400_000) });
}

function progressFallback(phase) {
  if (phase === 'queued') return tx('s.command-center.activeWorkModel.7');
  if (phase === 'pi_deciding') return tx('s.command-center.activeWorkModel.8');
  if (phase === 'recovering') return tx('s.command-center.activeWorkModel.9');
  if (phase === 'waiting_approval') return tx('s.command-center.activeWorkModel.10');
  return tx('s.command-center.activeWorkModel.11');
}

function formatDuration(milliseconds) {
  const totalSeconds = Math.floor(milliseconds / 1000);
  if (totalSeconds < 60) return tx('s.command-center.activeWorkModel.12', { value: Math.max(totalSeconds, 0) });
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) return tx('s.command-center.activeWorkModel.13', { totalMinutes });
  const totalHours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (totalHours < 24) return minutes > 0 ? tx('s.command-center.activeWorkModel.14', { totalHours, minutes }) : tx('s.command-center.activeWorkModel.15', { totalHours });
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return hours > 0 ? tx('s.command-center.activeWorkModel.16', { days, hours }) : tx('s.command-center.activeWorkModel.17', { days });
}

function timestamp(value) {
  const parsed = value instanceof Date ? value.getTime() : Date.parse(String(value || ''));
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}
