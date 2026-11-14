import assert from 'node:assert/strict';
import test from 'node:test';
import { briefAgeDays, briefMeta, contactPayload, dutyText, formFromServer, schedulePayload, toggleWorkday, validateForm } from './contactScheduleModel.js';

// TD-6 / TD-5 F10：表单与后端字段的往返、校验。全部为构造数据。
const PROACTIVE = { enabled: true, wait_minutes: 45, event_daily_limit: 8, event_min_gap_minutes: 20, midday_enabled: false, midday_at: '13:00' };
const SETTINGS = { channel: 'telegram', chat_id: 'tg-chat', user_id: 'tg-user', daily_limit: 100, urgent_per_day: 3, notify_pending: true, proactive: PROACTIVE };
const SCHEDULE = {
  timezone: 'Asia/Shanghai', workdays: [1, 2, 3, 4, 5], work_start: '09:00', work_end: '19:00',
  morning_brief: '08:45', evening_brief: null,
  off_duty: { hold_notices: true, hold_pending_digest: false }, briefs: { replace_daily_digest: true },
};

test('editable settings round-trip without resubmitting the bound identity', () => {
  const form = formFromServer(SETTINGS, SCHEDULE);
  assert.equal(validateForm(form), '');
  const editable = { ...SETTINGS };
  delete editable.user_id;
  assert.deepEqual(contactPayload(form), editable);
  assert.equal(form.userId, SETTINGS.user_id);
  assert.deepEqual(schedulePayload(form), SCHEDULE);
  assert.equal(form.eveningEnabled, false);
  assert.equal(form.eveningBrief, '19:15'); // 重新启用时有默认值
});

test('clearing the channel clears its target without posting an identity', () => {
  const form = { ...formFromServer(SETTINGS, SCHEDULE), channel: '' };
  const editable = { ...SETTINGS };
  delete editable.user_id;
  assert.deepEqual(contactPayload(form), { ...editable, channel: '', chat_id: '' });
});

test('validation mirrors the backend rules', () => {
  const base = formFromServer(SETTINGS, SCHEDULE);
  assert.equal(validateForm({ ...base, userId: '' }), ''); // 接收通知不要求文字审批身份
  assert.match(validateForm({ ...base, chatId: ' ' }), /主联系会话/);
  assert.match(validateForm({ ...base, dailyLimit: '0' }), /每日上限/);
  assert.match(validateForm({ ...base, proactiveWaitMinutes: '5' }), /等多久/);
  assert.match(validateForm({ ...base, proactiveEventDailyLimit: '101' }), /每天提醒/);
  assert.match(validateForm({ ...base, proactiveEventMinGap: '-1' }), /间隔/);
  assert.match(validateForm({ ...base, proactiveMiddayEnabled: true, proactiveMiddayAt: '1300' }), /午间/);
  assert.equal(validateForm({ ...base, proactiveMiddayAt: 'bad' }), ''); // 午间关闭时不校验时间
  assert.match(validateForm({ ...base, urgentPerDay: '2.5' }), /紧急/);
  assert.match(validateForm({ ...base, workStart: '9:00' }), /上班时间/);
  assert.match(validateForm({ ...base, workEnd: '09:00' }), /不能相同/);
  assert.match(validateForm({ ...base, morningBrief: '25:00' }), /早报/);
  assert.equal(validateForm({ ...base, eveningBrief: 'bad' }), ''); // 晚报关闭时不校验
  assert.equal(validateForm({ ...base, workStart: '22:00', workEnd: '06:00' }), ''); // 跨午夜允许
});

test('workday toggling keeps a sorted list', () => {
  assert.deepEqual(toggleWorkday([1, 2, 3], 0), [0, 1, 2, 3]);
  assert.deepEqual(toggleWorkday([0, 1, 2], 1), [0, 2]);
});

test('duty and brief descriptions', () => {
  assert.equal(dutyText({ on_duty: true }), '现在是上班时间');
  assert.equal(dutyText({ on_duty: false, next_work_start: '2026-11-02T01:00:00.000Z' }, () => '周一 09:00'), '现在下班值守，周一 09:00 恢复');
  assert.equal(briefMeta({ kind: 'morning', generated_by: 'facts_only', delivery_status: 'app_delivered' }), '早报 · 事实清单 · 已发到手机 App');
  assert.equal(briefMeta({ kind: 'morning', generated_by: 'facts_only', delivery_status: 'sent' }), '早报 · 事实清单 · 已发到联系我');
  assert.equal(briefMeta({ kind: 'morning', generated_by: 'facts_only', delivery_status: 'queued' }), '早报 · 事实清单 · 已排队，等待送达');
  assert.equal(briefMeta({ kind: 'manual', generated_by: 'model', delivery_status: 'not_configured' }), '简报 · 玄武写的 · 尚未选择主联系会话，只在这里');
});

test('brief age counts completed 24-hour intervals and handles invalid dates', () => {
  const now = Date.parse('2026-11-10T08:00:00Z');
  assert.equal(briefAgeDays('2026-11-06T07:59:00Z', now), 4);
  assert.equal(briefAgeDays('2026-11-09T08:00:00Z', now), 1);
  assert.equal(briefAgeDays('2026-11-09T08:00:01Z', now), 0);
  assert.equal(briefAgeDays('unknown', now), 0);
});

test('proactive defaults match the backend when the server omits them', () => {
  const form = formFromServer({ ...SETTINGS, proactive: undefined }, SCHEDULE);
  assert.deepEqual(contactPayload(form).proactive, {
    enabled: true, wait_minutes: 60, event_daily_limit: null, event_min_gap_minutes: null, midday_enabled: true, midday_at: '12:30',
  });
});
