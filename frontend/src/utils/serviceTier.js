import { tx } from '../i18n/tx.js';
export const SERVICE_TIER_STANDARD = '';
export const SERVICE_TIER_FAST = 'priority';

export const SERVICE_TIER_OPTIONS = [
  { value: SERVICE_TIER_STANDARD, label: tx('s.utils.serviceTier.1'), shortLabel: tx('s.utils.serviceTier.1') },
  { value: SERVICE_TIER_FAST, label: tx('s.utils.serviceTier.2'), shortLabel: tx('s.utils.serviceTier.2'), description: '1.5x speed, increased usage' },
];

export function serviceTierOptions(selectedValue = SERVICE_TIER_STANDARD) {
  const normalized = normalizeServiceTier(selectedValue);
  if (!normalized || SERVICE_TIER_OPTIONS.some(option => option.value === normalized)) {
    return SERVICE_TIER_OPTIONS;
  }
  return [...SERVICE_TIER_OPTIONS, { value: normalized, label: normalized, shortLabel: normalized }];
}

export function normalizeServiceTier(value) {
  return String(value || '').trim();
}
