import { tx } from '../../i18n/tx.js';
const percentage = value => typeof value === 'number' && Number.isFinite(value) ? `${(value * 100).toFixed(0)}%` : '—';
const count = value => typeof value === 'number' && Number.isFinite(value) ? value : '—';

export const RANGE_OPTIONS = [7, 30, 90];

export function effectivenessFacts(data) {
  return [
    { label: tx('s.command-center.deliveryEffectivenessModel.1'), value: count(data.sampled_works), detail: tx('s.command-center.deliveryEffectivenessModel.2', { value: data.completed_works ?? '—' }) },
    { label: tx('s.command-center.deliveryEffectivenessModel.3'), value: percentage(data.delivery_rate), detail: tx('s.command-center.deliveryEffectivenessModel.4', { value: data.delivered_works ?? '—', value2: data.sampled_works ?? '—' }) },
    { label: tx('s.command-center.deliveryEffectivenessModel.5'), value: count(data.help_requested_works), detail: tx('s.command-center.deliveryEffectivenessModel.6') },
    { label: tx('s.command-center.deliveryEffectivenessModel.7'), value: metricDuration(data.duration?.median_ms), detail: tx('s.command-center.deliveryEffectivenessModel.8') },
    { label: tx('s.command-center.deliveryEffectivenessModel.9'), value: currencySubtotal(data.execution_cost), detail: tx('s.command-center.deliveryEffectivenessModel.10', { value: data.execution_cost?.known_works ?? '—' }) },
  ];
}

export function diagnosticFacts(data) {
  const reflection = data.supervisor?.reflection;
  return [
    { label: tx('s.command-center.deliveryEffectivenessModel.11'), value: count(data.recovery?.repeated_run_works), detail: tx('s.command-center.deliveryEffectivenessModel.12') },
    { label: tx('s.command-center.deliveryEffectivenessModel.13'), value: percentage(data.recovery?.delivery_rate), detail: tx('s.command-center.deliveryEffectivenessModel.14', { value: data.recovery?.delivered_works ?? '—', value2: data.recovery?.works ?? '—' }) },
    { label: tx('s.command-center.deliveryEffectivenessModel.15'), value: count(data.recovery?.repeated_no_progress_works), detail: tx('s.command-center.deliveryEffectivenessModel.16', { value: data.recovery?.no_progress_attempts ?? '—' }) },
    { label: tx('s.command-center.deliveryEffectivenessModel.17'), value: metricDuration(data.waiting?.run_gap_ms), detail: tx('s.command-center.deliveryEffectivenessModel.18') },
    { label: tx('s.command-center.deliveryEffectivenessModel.19'), value: metricDuration(data.waiting?.approval_recorded_ms), detail: tx('s.command-center.deliveryEffectivenessModel.20') },
    { label: tx('s.command-center.deliveryEffectivenessModel.21'), value: `${data.memory?.injected_works ?? '—'} / ${data.memory?.cited_works ?? '—'}`, detail: tx('s.command-center.deliveryEffectivenessModel.22') },
    { label: tx('s.command-center.deliveryEffectivenessModel.23'), value: reflection?.known_cost_usd == null ? '—' : `USD ${reflection.known_cost_usd.toFixed(2)}`, detail: tx('s.command-center.deliveryEffectivenessModel.24', { value: reflection?.recorded_attempts ?? '—' }) },
  ];
}

export const currencySubtotal = cost => cost?.by_currency?.length
  ? cost.by_currency.map(item => `${item.currency} ${(item.amount_micros / 1e6).toFixed(2)}`).join(' / ') : '—';

export function metricDuration(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const minutes = Math.round(value / 60000);
  if (minutes < 60) return tx('s.command-center.deliveryEffectivenessModel.25', { minutes });
  const hours = minutes / 60;
  return hours < 48 ? tx('s.command-center.deliveryEffectivenessModel.26', { value: hours.toFixed(1) }) : tx('s.command-center.deliveryEffectivenessModel.27', { value: (hours / 24).toFixed(1) });
}

// 按本地时区的自然日取最近 N 天，含今天；夏令时多出的一小时不得超过接口的 N 天上限。
export function deliveryRange(days, now = new Date()) {
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - 1;
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1).getTime();
  return { from: new Date(Math.max(start, end + 1 - days * 86400000)).toISOString(), to: new Date(end).toISOString() };
}
