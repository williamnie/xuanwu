import { readAppSource } from '../../test-support/readAppSource.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readLocalizedSource as readFileSync } from '../../test-support/localizedSource.js';
import {
  cronFromForm, describeFrequency, emptyScheduleForm, filterSchedules, frequencyFromCron, issueScheduleForm,
  localInputValue, scheduleCreateRequest, scheduleFormFromView, scheduleUpdatePayload, todoScheduleForm, validateScheduleForm
} from './automationsModel.js';

const t = (key, values = {}) => `${key}${Object.keys(values).length ? JSON.stringify(values) : ''}`;

const RECURRING = {
  expression: '30 8 * * 1-5', goal: '检查 CI', id: 'automation:recurring-1', issue_id: 0, kind: 'recurring_issue',
  name: '每日 CI', next_run_at: '2026-11-17T00:30:00.000Z', project_id: 'demo', recent_issue_ids: [], recent_issues: [],
  status: 'active', timezone: 'Asia/Shanghai', title: '每日 CI 巡检'
};

test('frequency presets round-trip through cron', () => {
  assert.equal(cronFromForm({ frequency: 'daily', time: '09:05' }), '5 9 * * *');
  assert.equal(cronFromForm({ frequency: 'weekdays', time: '18:00' }), '0 18 * * 1-5');
  assert.equal(cronFromForm({ frequency: 'weekly', time: '10:30', weekday: '5' }), '30 10 * * 5');
  assert.equal(cronFromForm({ frequency: 'hourly', minute: '15' }), '15 * * * *');
  assert.equal(cronFromForm({ expression: ' 0  */2 * * * ', frequency: 'custom' }), '0 */2 * * *');
  assert.deepEqual(frequencyFromCron('30 8 * * 1-5'), { expression: '30 8 * * 1-5', frequency: 'weekdays', time: '08:30' });
  assert.deepEqual(frequencyFromCron('0 10 * * 0'), { expression: '0 10 * * 0', frequency: 'weekly', time: '10:00', weekday: '0' });
  assert.equal(frequencyFromCron('0 9 1 * *').frequency, 'custom');
  assert.equal(describeFrequency(RECURRING, t), 'schedules.freqText.weekdays{"time":"08:30"}');
});

test('one-time schedule only needs an Issue and a local time; project follows the Issue', () => {
  const form = { ...issueScheduleForm(42), run_at: '2026-11-17T09:00', timezone: 'Asia/Shanghai' };
  assert.equal(validateScheduleForm(form), '');
  assert.deepEqual(scheduleCreateRequest(form), {
    kind: 'issue_once', payload: { issue_id: 42, name: undefined, run_at: '2026-11-17T09:00', timezone: 'Asia/Shanghai' }
  });
  assert.equal(validateScheduleForm({ ...form, issue_id: '' }), 'schedules.invalid.issue');
  assert.equal('project_id' in scheduleCreateRequest(form).payload, false);
});

test('recurring schedule requires project, short title, goal and a valid frequency', () => {
  const form = { ...emptyScheduleForm('recurring_issue', 'demo'), goal: '检查 CI', title: '每日 CI 巡检', timezone: 'UTC' };
  assert.equal(validateScheduleForm(form), '');
  assert.deepEqual(scheduleCreateRequest(form).payload, {
    expression: '0 9 * * 1-5', goal: '检查 CI', name: undefined, project_id: 'demo', timezone: 'UTC', title: '每日 CI 巡检'
  });
  assert.equal(validateScheduleForm({ ...form, project_id: '' }), 'schedules.invalid.project');
  assert.equal(validateScheduleForm({ ...form, title: 'x'.repeat(37) }), 'schedules.invalid.title');
  assert.equal(validateScheduleForm({ ...form, goal: ' ' }), 'schedules.invalid.goal');
  assert.equal(validateScheduleForm({ ...form, expression: '0 9 *', frequency: 'custom' }), 'schedules.invalid.cron');
});

test('editing a recurring schedule restores the preset and sends only template fields', () => {
  const form = scheduleFormFromView(RECURRING);
  assert.equal(form.frequency, 'weekdays');
  assert.equal(form.time, '08:30');
  assert.equal(form.run_at, '2026-11-17T08:30');
  assert.deepEqual(scheduleUpdatePayload({ ...form, title: '工作日巡检' }), {
    expression: '30 8 * * 1-5', goal: '检查 CI', name: '每日 CI', timezone: 'Asia/Shanghai', title: '工作日巡检'
  });
});

test('to-do opens a recurring draft with its title and goal but no project', () => {
  const form = todoScheduleForm({ goal: '整理摘要', id: 'todo-12', title: '周报' });
  assert.equal(form.kind, 'recurring_issue');
  assert.equal(form.project_id, '');
  assert.equal(form.goal, '整理摘要');
  assert.equal(validateScheduleForm(form), 'schedules.invalid.project');
});

test('filters by kind and user-visible identity, and formats local input in the app timezone', () => {
  const items = [RECURRING, { id: 'automation:issue-7-x', issue: { id: 7, title: 'Release' }, issue_id: 7, kind: 'issue_once', name: '定时执行 #7', project_id: 'web' }];
  assert.deepEqual(filterSchedules(items, { kind: 'issue_once' }).map(item => item.id), ['automation:issue-7-x']);
  assert.deepEqual(filterSchedules(items, { query: '#7' }).map(item => item.id), ['automation:issue-7-x']);
  assert.deepEqual(filterSchedules(items, { query: 'demo' }).map(item => item.id), ['automation:recurring-1']);
  assert.equal(localInputValue(new Date('2026-11-17T01:00:00.000Z'), 'Asia/Shanghai'), '2026-11-17T09:00');
});

test('schedules page uses the schedule API, not Workflow/mode/policy fields', () => {
  const page = readFileSync(new URL('./Automations.jsx', import.meta.url), 'utf8');
  const editor = readFileSync(new URL('./schedules/ScheduleEditor.jsx', import.meta.url), 'utf8');
  const app = readAppSource();
  for (const token of ['schedulesApi', 'ScheduleEditor', 'History', 'runNow', 'subscribeToEvents', 'ScheduleState', 'confirmCancel']) assert.match(page, new RegExp(token));
  assert.match(editor, /createPortal\([\s\S]*document\.body/);
  for (const source of [page, editor]) {
    assert.doesNotMatch(source, /workflow_ref|permission_policy_ref|execute_allowed|nativeAutomationsApi/);
  }
  assert.match(app, /currentPage === 'automations'[\s\S]*<Automations/);
});

test('Issue detail offers a 定时执行 control for triage/todo Issues', () => {
  const detail = readFileSync(new URL('./WorkDetail.jsx', import.meta.url), 'utf8');
  assert.match(detail, /<IssueScheduleControl[^>]*canSchedule=/);
});
