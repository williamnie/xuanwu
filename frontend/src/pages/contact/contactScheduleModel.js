import { getAppLocale, withAppTimeZone } from '../../utils/appTime.js';
// TD-6 / TD-5 F10：联系我、作息、简报设置的表单模型。与后端 pi/contact/{contactSettings,userSchedule}.ts 的校验规则一致。

export const WEEKDAYS = [
  [1, '一'], [2, '二'], [3, '三'], [4, '四'], [5, '五'], [6, '六'], [0, '日'],
];
export const CONTACT_CHANNELS = [
  ['', '暂不选择主联系会话'], ['feishu', '飞书机器人'], ['telegram', 'Telegram'],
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
  if (form.channel && !form.chatId.trim()) return '请选择或填写主联系会话';
  if (!form.dailyUnlimited && !integerIn(form.dailyLimit, 1, 1000)) return '每日上限要是 1 到 1000 的整数';
  if (!form.urgentUnlimited && !integerIn(form.urgentPerDay, 0, 50)) return '每天紧急次数要是 0 到 50 的整数';
  if (!integerIn(form.proactiveWaitMinutes, 10, 1440)) return '等多久提醒要是 10 到 1440 的整数（分钟）';
  if (!form.proactiveDailyUnlimited && !integerIn(form.proactiveEventDailyLimit, 0, 100)) return '每天提醒次数要是 0 到 100 的整数';
  if (!form.proactiveGapUnlimited && !integerIn(form.proactiveEventMinGap, 0, 720)) return '提醒间隔要是 0 到 720 的整数（分钟）';
  if (form.proactiveMiddayEnabled && !CLOCK.test(form.proactiveMiddayAt)) return '午间时间要写成 HH:MM';
  if (!form.timezone.trim()) return '时区不能为空';
  for (const [label, value] of [['上班时间', form.workStart], ['下班时间', form.workEnd]]) {
    if (!CLOCK.test(value)) return `${label}要写成 HH:MM`;
  }
  if (form.workStart === form.workEnd) return '上班和下班时间不能相同';
  if (form.morningEnabled && !CLOCK.test(form.morningBrief)) return '早报时间要写成 HH:MM';
  if (form.eveningEnabled && !CLOCK.test(form.eveningBrief)) return '晚报时间要写成 HH:MM';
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
  if (view.on_duty) return '现在是上班时间';
  return view.next_work_start ? `现在下班值守，${formatTime(view.next_work_start)} 恢复` : '现在下班值守（没有工作日）';
}

export const BRIEF_KIND_LABELS = { morning: '早报', evening: '晚报', manual: '简报' };

export function briefAgeDays(createdAt, now = Date.now()) {
  const age = now - Date.parse(createdAt);
  return Number.isFinite(age) ? Math.max(0, Math.floor(age / 86_400_000)) : 0;
}

const BRIEF_DELIVERY_TARGETS = new Map([['sent', '联系我'], ['app_delivered', '手机 App']]);

export function briefGeneratedMessage(brief) {
  const target = BRIEF_DELIVERY_TARGETS.get(brief?.delivery_status);
  return target ? `简报已生成并发到${target}` : '简报已生成';
}

export function briefMeta(brief) {
  if (!brief) return '';
  const kind = BRIEF_KIND_LABELS[brief.kind] || '简报';
  const how = brief.generated_by === 'model' ? '玄武写的' : '事实清单';
  const target = BRIEF_DELIVERY_TARGETS.get(brief.delivery_status);
  const delivered = target ? `已发到${target}`
    : brief.delivery_status === 'queued' ? '已排队，等待送达'
      : brief.delivery_status === 'not_configured' ? '尚未选择主联系会话，只在这里' : brief.delivery_status || '未发送';
  return `${kind} · ${how} · ${delivered}`;
}

function integerIn(value, min, max) {
  const number = Number(value);
  return String(value).trim() !== '' && Number.isInteger(number) && number >= min && number <= max;
}
