import { afterEach, expect, test } from 'bun:test';
import { formatMessageTime } from '../pages/messages/messagesModel.js';
import { formatDateTime, getAppTimeZone, setAppLocale, setAppTimeZone, withAppTimeZone, zonedParts } from './appTime.js';

afterEach(() => { setAppTimeZone(''); setAppLocale('zh-CN'); });

// 同一时刻在不同用户时区下显示不同：2026-11-05T07:51:00Z = 北京 15:51 = 洛杉矶 前一天 23:51。
const AT = '2026-11-05T07:51:00.000Z';

test('times follow the user time zone, not the browser', () => {
  setAppTimeZone('Asia/Shanghai');
  expect(zonedParts(AT)).toEqual({ year: 2026, month: 11, day: 5, hour: 15, minute: 51 });
  expect(formatMessageTime(AT, new Date('2026-11-05T09:00:00.000Z'))).toBe('15:51');
  setAppTimeZone('America/Los_Angeles');
  expect(zonedParts(AT)).toEqual({ year: 2026, month: 11, day: 4, hour: 23, minute: 51 });
  expect(formatMessageTime(AT, new Date('2026-11-05T09:00:00.000Z'))).toBe('11-04 23:51');
  expect(formatDateTime(AT)).toContain('23:51');
});

test('invalid zones are ignored and explicit options win', () => {
  setAppTimeZone('Mars/Base');
  expect(getAppTimeZone()).toBe('');
  expect(withAppTimeZone({ hour12: false })).toEqual({ hour12: false });
  setAppTimeZone('Asia/Tokyo');
  expect(withAppTimeZone({ timeZone: 'UTC' })).toEqual({ timeZone: 'UTC' });
  expect(withAppTimeZone()).toEqual({ timeZone: 'Asia/Tokyo' });
});
