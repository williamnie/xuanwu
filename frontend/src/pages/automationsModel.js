import { getAppTimeZone } from '../utils/appTime.js';

// 定时任务只决定「什么时候」；执行内容一律是 Issue（提醒除外）。
export const SCHEDULE_KINDS = ['issue_once', 'recurring_issue', 'reminder', 'legacy'];
export const CREATABLE_KINDS = ['issue_once', 'recurring_issue'];
export const FREQUENCIES = ['daily', 'weekdays', 'weekly', 'hourly', 'custom'];
export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0];
export const RECURRING_TITLE_MAX = 36;
export const GOAL_MAX = 16000;

export function defaultTimeZone() {
  return getAppTimeZone() || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

export function filterSchedules(items, { kind = '', query = '' } = {}) {
  const needle = String(query || '').trim().toLowerCase();
  return items.filter(item => !kind || item.kind === kind).filter(item => !needle || [
    item.name, item.title, item.project_id, item.issue?.title, item.issue_id ? `#${item.issue_id}` : '', item.reminder?.title
  ].some(value => String(value || '').toLowerCase().includes(needle)));
}

export function emptyScheduleForm(kind = 'issue_once', projectId = '', now = new Date()) {
  return {
    expression: '0 9 * * 1-5', frequency: 'weekdays', goal: '', issue_id: '', kind, minute: '0', name: '',
    project_id: projectId, run_at: localInputValue(new Date(now.getTime() + 60 * 60_000), defaultTimeZone()),
    time: '09:00', timezone: defaultTimeZone(), title: '', weekday: '1'
  };
}

/** 待办转周期任务：带上标题与内容，项目与频率由用户选。 */
export function todoScheduleForm(draft) {
  return {
    ...emptyScheduleForm('recurring_issue'),
    goal: String(draft?.goal || ''),
    title: [...String(draft?.title || '')].slice(0, RECURRING_TITLE_MAX).join('')
  };
}

/** 从 Issue 详情页打开时预填这个 Issue。 */
export function issueScheduleForm(issueId, projectId = '') {
  return { ...emptyScheduleForm('issue_once', projectId), issue_id: String(issueId || '') };
}

export function scheduleFormFromView(view) {
  const base = emptyScheduleForm(view?.kind || 'issue_once', view?.project_id || '');
  const timezone = view?.timezone || base.timezone;
  return {
    ...base,
    ...frequencyFromCron(view?.expression || base.expression),
    goal: view?.goal || '',
    issue_id: view?.issue_id ? String(view.issue_id) : '',
    name: view?.name || '',
    run_at: view?.next_run_at ? localInputValue(new Date(view.next_run_at), timezone) : base.run_at,
    timezone,
    title: view?.title || ''
  };
}

export function cronFromForm(form) {
  const [hour, minute] = String(form.time || '09:00').split(':').map(part => Number(part) || 0);
  switch (form.frequency) {
    case 'daily': return `${minute} ${hour} * * *`;
    case 'weekdays': return `${minute} ${hour} * * 1-5`;
    case 'weekly': return `${minute} ${hour} * * ${Number(form.weekday) || 0}`;
    case 'hourly': return `${Math.min(59, Math.max(0, Number(form.minute) || 0))} * * * *`;
    default: return String(form.expression || '').trim().replace(/\s+/g, ' ');
  }
}

/** 编辑已有周期任务时，能映射回预设的就回到预设，否则保留自定义 cron。 */
export function frequencyFromCron(expression) {
  const text = String(expression || '').trim().replace(/\s+/g, ' ');
  const match = /^(\d{1,2}) (\*|\d{1,2}) \* \* (\*|1-5|[0-6])$/.exec(text);
  const custom = { expression: text, frequency: 'custom' };
  if (!match) return custom;
  const [, minute, hour, day] = match;
  if (hour === '*') return day === '*' ? { expression: text, frequency: 'hourly', minute } : custom;
  const time = `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`;
  if (day === '*') return { expression: text, frequency: 'daily', time };
  if (day === '1-5') return { expression: text, frequency: 'weekdays', time };
  return { expression: text, frequency: 'weekly', time, weekday: day };
}

export function describeFrequency(view, t) {
  if (!view?.expression) return '';
  const preset = frequencyFromCron(view.expression);
  if (preset.frequency === 'daily') return t('schedules.freqText.daily', { time: preset.time });
  if (preset.frequency === 'weekdays') return t('schedules.freqText.weekdays', { time: preset.time });
  if (preset.frequency === 'weekly') return t('schedules.freqText.weekly', { day: t(`schedules.weekday.${preset.weekday}`), time: preset.time });
  if (preset.frequency === 'hourly') return t('schedules.freqText.hourly', { minute: String(preset.minute).padStart(2, '0') });
  return t('schedules.freqText.custom', { expression: view.expression });
}

/** 返回第一个校验失败的文案键；空字符串表示可以保存。 */
export function validateScheduleForm(form, mode = 'create') {
  if (form.kind === 'issue_once') {
    if (mode === 'create' && !(Number(form.issue_id) > 0)) return 'schedules.invalid.issue';
    if (!form.run_at) return 'schedules.invalid.runAt';
    return '';
  }
  if (mode === 'create' && !form.project_id) return 'schedules.invalid.project';
  const title = String(form.title || '').trim();
  if (!title || [...title].length > RECURRING_TITLE_MAX) return 'schedules.invalid.title';
  const goal = String(form.goal || '').trim();
  if (!goal || goal.length > GOAL_MAX) return 'schedules.invalid.goal';
  if (cronFromForm(form).split(' ').length !== 5) return 'schedules.invalid.cron';
  if (!String(form.timezone || '').trim()) return 'schedules.invalid.timezone';
  return '';
}

export function scheduleCreateRequest(form) {
  if (form.kind === 'issue_once') {
    return { kind: 'issue_once', payload: {
      issue_id: Number(form.issue_id), name: form.name.trim() || undefined, run_at: form.run_at, timezone: form.timezone.trim()
    } };
  }
  return { kind: 'recurring_issue', payload: {
    expression: cronFromForm(form), goal: form.goal.trim(), name: form.name.trim() || undefined,
    project_id: form.project_id, timezone: form.timezone.trim(), title: form.title.trim()
  } };
}

export function scheduleUpdatePayload(form) {
  if (form.kind === 'issue_once') return { run_at: form.run_at, timezone: form.timezone.trim(), ...(form.name.trim() ? { name: form.name.trim() } : {}) };
  return {
    expression: cronFromForm(form), goal: form.goal.trim(), timezone: form.timezone.trim(), title: form.title.trim(),
    ...(form.name.trim() ? { name: form.name.trim() } : {})
  };
}

export function issueHref(issueId) {
  return `#/tasks?workId=${encodeURIComponent(`xw:work:issues:${issueId}`)}`;
}

/** datetime-local 的值（某时区的当地时间）；后端按同一时区解析回 UTC。 */
export function localInputValue(date, timezone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    day: '2-digit', hour: '2-digit', hourCycle: 'h23', minute: '2-digit', month: '2-digit', timeZone: timezone, year: 'numeric'
  }).formatToParts(date).filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}
