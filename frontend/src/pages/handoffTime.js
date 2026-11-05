import { getAppLocale, withAppTimeZone } from '../utils/appTime.js';
export function formatHandoffTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString(getAppLocale(), withAppTimeZone({ hour12: false })) : value;
}
