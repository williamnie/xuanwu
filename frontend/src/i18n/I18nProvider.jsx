import { useCallback, useEffect, useMemo, useState } from 'react';
import { i18nApi } from '../api/i18n.js';
import {
  LANGUAGE_STORAGE_KEY,
  normalizeLanguage,
  translate,
} from './translations.js';
import { activeLanguage } from './tx.js';
import { I18nContext } from './context.js';
import { setAppLocale, setAppTimeZone } from '../utils/appTime.js';

export function I18nProvider({ children }) {
  const [language, setLanguage] = useState(activeLanguage);
  const [timeZone, setTimeZone] = useState({ time_zone: '', source: 'system' });

  useEffect(() => {
    setAppLocale(language);
    document.documentElement.lang = language;
    try { globalThis.localStorage?.setItem(LANGUAGE_STORAGE_KEY, language); } catch { /* storage is optional */ }
  }, [language]);

  const refreshLanguage = useCallback(async () => {
    const response = await i18nApi.getLanguage();
    applyTimeZone(response, setTimeZone);
    const current = activeLanguage();
    const next = normalizeLanguage(response?.language);
    // 服务端还没人选过语言：把本机（含按浏览器猜的）语言存上去，后续回答也跟着用。
    if (response?.language_source === 'default') {
      if (next !== current) i18nApi.setLanguage(current).catch(() => {});
      return current;
    }
    if (next !== current) switchPageLanguage(next);
    return next;
  }, []);

  const changeTimeZone = useCallback(async (value) => {
    const response = await i18nApi.setTimeZone(value);
    applyTimeZone(response, setTimeZone);
    return response?.time_zone || '';
  }, []);

  const changeLanguage = useCallback(async (value) => {
    const next = normalizeLanguage(value);
    if (next === language) return next;
    const previous = language;
    setLanguage(next);
    try {
      const response = await i18nApi.setLanguage(next);
      const persisted = normalizeLanguage(response?.language);
      setLanguage(persisted);
      if (persisted !== activeLanguage()) switchPageLanguage(persisted);
      return persisted;
    } catch (error) {
      setLanguage(previous);
      throw error;
    }
  }, [language]);

  const t = useCallback((key, variables) => translate(language, key, variables), [language]);
  const value = useMemo(
    () => ({ changeLanguage, changeTimeZone, language, refreshLanguage, t, timeZone }),
    [changeLanguage, changeTimeZone, language, refreshLanguage, t, timeZone],
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

// 模块里求过值的文案只在加载时取一次，换语言时整页重载最稳。
function switchPageLanguage(language) {
  try { globalThis.localStorage?.setItem(LANGUAGE_STORAGE_KEY, language); } catch { /* storage is optional */ }
  globalThis.location?.reload();
}

function applyTimeZone(response, setTimeZone) {
  if (!response?.time_zone) return;
  setAppTimeZone(response.time_zone);
  setTimeZone({ time_zone: response.time_zone, source: response.time_zone_source === 'user' ? 'user' : 'system' });
}
