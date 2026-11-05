import { useCallback, useEffect, useMemo, useState } from 'react';
import { i18nApi } from '../api/i18n.js';
import {
  LANGUAGE_STORAGE_KEY,
  normalizeLanguage,
  storedLanguage,
  translate,
} from './translations.js';
import { I18nContext } from './context.js';
import { setAppLocale, setAppTimeZone } from '../utils/appTime.js';

export function I18nProvider({ children }) {
  const [language, setLanguage] = useState(storedLanguage);
  const [timeZone, setTimeZone] = useState({ time_zone: '', source: 'system' });

  useEffect(() => {
    setAppLocale(language);
    document.documentElement.lang = language;
    try { globalThis.localStorage?.setItem(LANGUAGE_STORAGE_KEY, language); } catch { /* storage is optional */ }
  }, [language]);

  const refreshLanguage = useCallback(async () => {
    const response = await i18nApi.getLanguage();
    const next = normalizeLanguage(response?.language);
    setLanguage(next);
    applyTimeZone(response, setTimeZone);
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

function applyTimeZone(response, setTimeZone) {
  if (!response?.time_zone) return;
  setAppTimeZone(response.time_zone);
  setTimeZone({ time_zone: response.time_zone, source: response.time_zone_source === 'user' ? 'user' : 'system' });
}
