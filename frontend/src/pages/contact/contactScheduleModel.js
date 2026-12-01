import { getAppLocale, withAppTimeZone } from '../../utils/appTime.js';
import { tx } from '../../i18n/tx.js';
// TD-6 / TD-5 F10：联系我、作息、简报设置的表单模型。与后端 pi/contact/{contactSettings,userSchedule}.ts 的校验规则一致。

export const WEEKDAYS = [
  [1, tx('s.contact.contactScheduleModel.1')], [2, tx('s.contact.contactScheduleModel.2')], [3, tx('s.contact.contactScheduleModel.3')], [4, tx('s.contact.contactScheduleModel.4')], [5, tx('s.contact.contactScheduleModel.5')], [6, tx('s.contact.contactScheduleModel.6')], [0, tx('s.contact.contactScheduleModel.7')],
];
export const CONTACT_CHANNELS = [
  ['', tx('s.contact.contactScheduleModel.8')], ['feishu', tx('s.contact.contactScheduleModel.9')], ['telegram', 'Telegram'],
];
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const DEFAULT_MORNING = '08:45';
const DEFAULT_EVENING = '19:15';

export function formFromServer(settings = {}, schedule = {}) {
  return {
    channel: settings.channel || '',
    chatId: settings.chat_id || '',
    userId: settings.user_id || '',
    dailyUnlimited: settings.daily_limit == null,
    urgentUnlimited: settings.urgent_per_day == null,
    dailyLimit: String(settings.daily_limit ?? 100),
    urgentPerDay: String(settings.urgent_per_day ?? 3),
    notifyPending: settings.notify_pending !== false,
    proactiveEnabled: settings.proactive?.enabled !== false,
    proactiveWaitMinutes: String(settings.proactive?.wait_minutes ?? 60),
    proactiveDailyUnlimited: settings.proactive?.event_daily_limit == null,
    proactiveGapUnlimited: settings.proactive?.event_min_gap_minutes == null,
    proactiveEventDailyLimit: String(settings.proactive?.event_daily_limit ?? 12),
    proactiveEventMinGap: String(settings.proactive?.event_min_gap_minutes ?? 30),
    proactiveMiddayEnabled: settings.proactive?.midday_enabled !== false,
    proactiveMiddayAt: settings.proactive?.midday_at || '12:30',
    timezone: schedule.timezone || 'Asia/Shanghai',
    workdays: Array.isArray(schedule.workdays) ? [...schedule.workdays] : [1, 2, 3, 4, 5],
    workStart: schedule.work_start || '09:00',
    workEnd: schedule.work_end || '19:00',
    morningEnabled: schedule.morning_brief !== null,
    morningBrief: schedule.morning_brief || DEFAULT_MORNING,
    eveningEnabled: schedule.evening_brief !== null,
    eveningBrief: schedule.evening_brief || DEFAULT_EVENING,
    holdNotices: schedule.off_duty?.hold_notices !== false,
    holdPendingDigest: schedule.off_duty?.hold_pending_digest !== false,
    replaceDailyDigest: schedule.briefs?.replace_daily_digest !== false,
  };
}

export function toggleWorkday(workdays, day) {
  const next = workdays.includes(day) ? workdays.filter(item => item !== day) : [...workdays, day];
  return next.sort((a, b) => a - b);
}

/** 返回第一条校验错误（中文），没有错误返回 ''。 */
export function validateForm(form) {
  if (form.channel && !form.chatId.trim()) return tx('s.contact.contactScheduleModel.10');
  if (!form.dailyUnlimited && !integerIn(form.dailyLimit, 1, 1000)) return tx('s.contact.contactScheduleModel.11');
  if (!form.urgentUnlimited && !integerIn(form.urgentPerDay, 0, 50)) return tx('s.contact.contactScheduleModel.12');
  if (!integerIn(form.proactiveWaitMinutes, 10, 1440)) return tx('s.contact.contactScheduleModel.13');
  if (!form.proactiveDailyUnlimited && !integerIn(form.proactiveEventDailyLimit, 0, 100)) return tx('s.contact.contactScheduleModel.14');
  if (!form.proactiveGapUnlimited && !integerIn(form.proactiveEventMinGap, 0, 720)) return tx('s.contact.contactScheduleModel.15');
  if (form.proactiveMiddayEnabled && !CLOCK.test(form.proactiveMiddayAt)) return tx('s.contact.contactScheduleModel.16');
  if (!form.timezone.trim()) return tx('s.contact.contactScheduleModel.17');
  for (const [label, value] of [[tx('s.contact.contactScheduleModel.18'), form.workStart], [tx('s.contact.contactScheduleModel.19'), form.workEnd]]) {
    if (!CLOCK.test(value)) return tx('s.contact.contactScheduleModel.20', { label });
  }
  if (form.workStart === form.workEnd) return tx('s.contact.contactScheduleModel.21');
  if (form.morningEnabled && !CLOCK.test(form.morningBrief)) return tx('s.contact.contactScheduleModel.22');
  if (form.eveningEnabled && !CLOCK.test(form.eveningBrief)) return tx('s.contact.contactScheduleModel.23');
  return '';
}

export function contactPayload(form) {
  const channel = form.channel || '';
  return {
    channel,
    chat_id: channel ? form.chatId.trim() : '',
    daily_limit: form.dailyUnlimited ? null : Number(form.dailyLimit),
    urgent_per_day: form.urgentUnlimited ? null : Number(form.urgentPerDay),
    notify_pending: Boolean(form.notifyPending),
    proactive: {
      enabled: Boolean(form.proactiveEnabled),
      wait_minutes: Number(form.proactiveWaitMinutes),
      event_daily_limit: form.proactiveDailyUnlimited ? null : Number(form.proactiveEventDailyLimit),
      event_min_gap_minutes: form.proactiveGapUnlimited ? null : Number(form.proactiveEventMinGap),
      midday_enabled: Boolean(form.proactiveMiddayEnabled),
      midday_at: form.proactiveMiddayAt,
    },
  };
}

export function schedulePayload(form) {
  return {
    timezone: form.timezone.trim(),
    workdays: [...form.workdays].sort((a, b) => a - b),
    work_start: form.workStart,
    work_end: form.workEnd,
    morning_brief: form.morningEnabled ? form.morningBrief : null,
    evening_brief: form.eveningEnabled ? form.eveningBrief : null,
    off_duty: { hold_notices: Boolean(form.holdNotices), hold_pending_digest: Boolean(form.holdPendingDigest) },
    briefs: { replace_daily_digest: Boolean(form.replaceDailyDigest) },
  };
}

/** 作息状态一句话：在班 / 值守到何时。 */
export function dutyText(view, formatTime = value => new Date(value).toLocaleString(getAppLocale(), withAppTimeZone({ hour12: false }))) {
  if (!view) return '';
  if (view.on_duty) return tx('s.contact.contactScheduleModel.24');
  return view.next_work_start ? tx('s.contact.contactScheduleModel.25', { formatTime: formatTime(view.next_work_start) }) : tx('s.contact.contactScheduleModel.26');
}

export const BRIEF_KIND_LABELS = { morning: tx('s.contact.contactScheduleModel.27'), evening: tx('s.contact.contactScheduleModel.28'), manual: tx('s.contact.contactScheduleModel.29') };

export function briefAgeDays(createdAt, now = Date.now()) {
  const age = now - Date.parse(createdAt);
  return Number.isFinite(age) ? Math.max(0, Math.floor(age / 86_400_000)) : 0;
}

const BRIEF_DELIVERY_TARGETS = new Map([['sent', tx('s.contact.contactScheduleModel.30')], ['app_delivered', tx('s.contact.contactScheduleModel.31')]]);

export function briefGeneratedMessage(brief) {
  const target = BRIEF_DELIVERY_TARGETS.get(brief?.delivery_status);
  return target ? tx('s.contact.contactScheduleModel.32', { target }) : tx('s.contact.contactScheduleModel.33');
}

export function briefMeta(brief) {
  if (!brief) return '';
  const kind = BRIEF_KIND_LABELS[brief.kind] || tx('s.contact.contactScheduleModel.29');
  const how = brief.generated_by === 'model' ? tx('s.contact.contactScheduleModel.34') : tx('s.contact.contactScheduleModel.35');
  const target = BRIEF_DELIVERY_TARGETS.get(brief.delivery_status);
  const delivered = target ? tx('s.contact.contactScheduleModel.36', { target })
    : brief.delivery_status === 'queued' ? tx('s.contact.contactScheduleModel.37')
      : brief.delivery_status === 'not_configured' ? tx('s.contact.contactScheduleModel.38') : brief.delivery_status || tx('s.contact.contactScheduleModel.39');
  return `${kind} · ${how} · ${delivered}`;
}

function integerIn(value, min, max) {
  const number = Number(value);
  return String(value).trim() !== '' && Number.isInteger(number) && number >= min && number <= max;
}
