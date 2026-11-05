import { withAppTimeZone } from '../../utils/appTime.js';


export function formatTime(value, language) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString(language, withAppTimeZone()) : value;
}
