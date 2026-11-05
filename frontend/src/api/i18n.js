import { request } from './base.js';

export const i18nApi = {
  getLanguage: () => request('/api/i18n'),
  setLanguage: (language) => request('/api/i18n', {
    method: 'PUT',
    body: JSON.stringify({ language }),
  }),
  // TD-7：对话回复是否跟随用户消息的语言（原 persona.language_mode）。
  setChatLanguageMode: (mode) => request('/api/i18n', {
    method: 'PUT',
    body: JSON.stringify({ chat_language_mode: mode }),
  }),
  // 用户时区：整个玄武显示与计算本地时间的口径。
  setTimeZone: (timeZone) => request('/api/i18n', {
    method: 'PUT',
    body: JSON.stringify({ time_zone: timeZone }),
  }),
};
