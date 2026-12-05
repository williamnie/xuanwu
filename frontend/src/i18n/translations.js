import ZH_CN_work from './zh-CN/work.js';
import ZH_CN_interface from './zh-CN/interface.js';
import ZH_CN_chat from './zh-CN/chat.js';
import ZH_CN_automations from './zh-CN/automations.js';
import EN_US_work from './en-US/work.js';
import EN_US_interface from './en-US/interface.js';
import EN_US_chat from './en-US/chat.js';
import EN_US_automations from './en-US/automations.js';
import ZH_CN_onboarding from './zh-CN/onboarding.js';
import EN_US_onboarding from './en-US/onboarding.js';
import ZH_CN_matters from './zh-CN/matters.js';
import EN_US_matters from './en-US/matters.js';
import { EN_STRINGS, ZH_STRINGS } from './strings.js';

export const DEFAULT_LANGUAGE = 'zh-CN';
export const SUPPORTED_LANGUAGES = Object.freeze(['zh-CN', 'en-US']);
export const LANGUAGE_STORAGE_KEY = 'xuanwu-language';

const ZH_CN = Object.freeze({ ...ZH_CN_work, ...ZH_CN_interface, ...ZH_CN_chat, ...ZH_CN_automations, ...ZH_STRINGS, ...ZH_CN_onboarding, ...ZH_CN_matters });

const EN_US = Object.freeze({ ...EN_US_work, ...EN_US_interface, ...EN_US_chat, ...EN_US_automations, ...EN_STRINGS, ...EN_US_onboarding, ...EN_US_matters });

const RESOURCES = Object.freeze({ 'zh-CN': ZH_CN, 'en-US': EN_US });

export function availableTranslationKeys(language) {
  return Object.keys(RESOURCES[normalizeLanguage(language)] || {}).sort();
}

export function normalizeLanguage(value) {
  const text = String(value || '').trim().toLowerCase();
  if (text === 'en' || text.startsWith('en-')) return 'en-US';
  if (text === 'zh' || text.startsWith('zh-')) return 'zh-CN';
  return DEFAULT_LANGUAGE;
}

export function translate(language, key, variables = {}) {
  const normalized = normalizeLanguage(language);
  const template = RESOURCES[normalized]?.[key] ?? RESOURCES[DEFAULT_LANGUAGE]?.[key] ?? key;
  return String(template).replace(/\{([a-zA-Z0-9_]+)\}/g, (_, name) => String(variables[name] ?? `{${name}}`));
}

/** 本机记住的语言；没记过时按浏览器语言猜（只认中文和英文，其余用默认）。 */
export function storedLanguage() {
  let saved = null;
  try {
    saved = globalThis.localStorage?.getItem(LANGUAGE_STORAGE_KEY);
  } catch { /* storage is optional */ }
  if (saved) return normalizeLanguage(saved);
  return browserLanguage() || DEFAULT_LANGUAGE;
}

/** 浏览器首选语言里第一个支持的；都不支持时返回空串。 */
export function browserLanguage() {
  const nav = globalThis.navigator;
  const candidates = [...(Array.isArray(nav?.languages) ? nav.languages : []), nav?.language].filter(Boolean);
  for (const candidate of candidates) {
    const text = String(candidate).trim().toLowerCase();
    if (text === 'en' || text.startsWith('en-')) return 'en-US';
    if (text === 'zh' || text.startsWith('zh-')) return 'zh-CN';
  }
  return '';
}

/** 本机是否明确记过语言（没记过时 storedLanguage 是按浏览器猜的）。 */
export function hasStoredLanguage() {
  try {
    return Boolean(globalThis.localStorage?.getItem(LANGUAGE_STORAGE_KEY));
  } catch {
    return false;
  }
}
