import { tx } from './i18n/tx.js';
export const PRODUCT_TERMS = Object.freeze({
  product: tx('s.brand.1'),
  productLatin: 'Xuanwu',
  supervisor: 'Xuanwu assistant',
  supervisorShort: 'Xuanwu assistant',
  runner: 'Runner',
  runtimeId: 'xuanwu',
});

export const PRODUCT_NAV_LABELS = Object.freeze({
  commandCenter: tx('s.brand.2'),
  askXuanwu: tx('s.brand.6'),
  work: tx('s.brand.3'),
  messages: tx('s.brand.7'),
  runs: tx('s.brand.4'),
  automations: tx('s.brand.5'),
  matters: tx('nav.matters'),
  assistant: tx('s.brand.8'),
  analytics: tx('s.brand.9'),
  projects: tx('s.brand.10'),
  settings: tx('s.brand.11'),
});

export const BRAND = Object.freeze({
  name: PRODUCT_TERMS.productLatin,
  hanzi: PRODUCT_TERMS.product,
  descriptor: 'AI Engineering Control Plane',
  tagline: 'Local-first · Verification-first',
});
