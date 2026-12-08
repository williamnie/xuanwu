import { tx } from '../../i18n/tx.js';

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

export function activeWorkHasActiveRun(item) {
  return ['running', 'recovering'].includes(item?.latest_run?.status);
}

export function formatRelativeTime(value, now = new Date()) {
  const elapsed = timestamp(now) - timestamp(value);
  if (!value || !Number.isFinite(elapsed) || elapsed < 0) return '';
  if (elapsed < 60_000) return tx('s.command-center.activeWorkModel.3');
  if (elapsed < 3_600_000) return tx('s.command-center.activeWorkModel.4', { value: Math.floor(elapsed / 60_000) });
  if (elapsed < 86_400_000) return tx('s.command-center.activeWorkModel.5', { value: Math.floor(elapsed / 3_600_000) });
  return tx('s.command-center.activeWorkModel.6', { value: Math.floor(elapsed / 86_400_000) });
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
