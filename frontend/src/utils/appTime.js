// 页面显示时间的唯一口径：用户在 设置 · 通用 选的时区（后端 /api/i18n 的 time_zone，没选过时为服务器时区）
// 和界面语言。不用浏览器所在时区，否则同一条消息在不同电脑上显示的时间不一样，也和分拣、简报用的时间对不上。
let appTimeZone = '';
let appLocale = 'zh-CN';

export function isValidTimeZone(value) {
  const zone = String(value || '').trim();
  if (!zone) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export function setAppTimeZone(value) {
  appTimeZone = isValidTimeZone(value) ? String(value).trim() : '';
}

export function getAppTimeZone() {
  return appTimeZone;
}

export function setAppLocale(value) {
  appLocale = value === 'en-US' ? 'en-US' : 'zh-CN';
}

export function getAppLocale() {
  return appLocale;
}

/** 给 toLocale* / Intl.DateTimeFormat 的选项补上用户时区（调用方显式给了 timeZone 时不覆盖）。 */
export function withAppTimeZone(options = {}) {
  if (!appTimeZone || options.timeZone) return options;
  return { ...options, timeZone: appTimeZone };
}

function toDate(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** 日期 + 时间，24 小时制。非法值原样返回字符串。 */
export function formatDateTime(value, options = {}) {
  const date = toDate(value);
  if (!date) return String(value ?? '');
  return date.toLocaleString(options.locale || appLocale, withAppTimeZone({ hour12: false, ...stripLocale(options) }));
}

export function formatDate(value, options = {}) {
  const date = toDate(value);
  if (!date) return String(value ?? '');
  return date.toLocaleDateString(options.locale || appLocale, withAppTimeZone(stripLocale(options)));
}

export function formatTime(value, options = {}) {
  const date = toDate(value);
  if (!date) return String(value ?? '');
  return date.toLocaleTimeString(options.locale || appLocale, withAppTimeZone({ hour12: false, ...stripLocale(options) }));
}

/** 用户时区下的年月日时分（数字），供自己拼格式或判断"是不是今天"。 */
export function zonedParts(value) {
  const date = toDate(value);
  if (!date) return null;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', withAppTimeZone({
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })).formatToParts(date).map(part => [part.type, part.value]));
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour: Number(parts.hour), minute: Number(parts.minute) };
}

function stripLocale(options) {
  const rest = { ...options };
  delete rest.locale;
  return rest;
}
