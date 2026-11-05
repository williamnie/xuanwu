import { readAppSource } from '../../test-support/readAppSource.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  automationCreatePayload, automationForm, automationUpdatePayload, filterAutomations, inboxCronForm,
  triggerChanged, triggerUpdatePayload
} from './automationsModel.js';

const DETAIL = {
  automation: {
    id: 'automation:weekday-review', mode: 'propose', name: 'Weekday review', next_run_at: '2026-07-20T01:00:00.000Z',
    owner: { kind: 'project', project_id: 'demo' }, permission_policy_ref: 'project-policy:demo', revision: 3,
    status: 'active', workflow_ref: 'workflow:investigate@1'
  },
  trigger: { type: 'cron', config: { expression: '0 9 * * 1-5', timezone: 'Asia/Shanghai' } }
};

test('builds native create/update/trigger payloads without legacy cron or pi fields', () => {
  const form = automationForm(DETAIL);
  assert.deepEqual(automationCreatePayload(form).trigger, DETAIL.trigger);
  assert.equal(automationCreatePayload({ ...form, id: '' }).id, 'weekday-review');
  assert.deepEqual(automationUpdatePayload({ ...form, name: 'Edited' }, 3), {
    expected_revision: 3, mode: 'propose', name: 'Edited', next_run_at: '2026-07-20T01:00:00.000Z',
    permission_policy_ref: 'project-policy:demo', workflow_ref: 'workflow:investigate@1'
  });
  assert.equal(triggerChanged(form, DETAIL), false);
  assert.deepEqual(triggerUpdatePayload({ ...form, trigger_type: 'continuous', trigger_interval: '60' }, 4), {
    expected_revision: 4, next_run_at: '2026-07-20T01:00:00.000Z',
    trigger: { type: 'continuous', config: { poll_interval_seconds: 60 } }
  });
});

test('filters list by user-visible identity', () => {
  const items = [DETAIL.automation, { id: 'automation:release', name: 'Release', owner: { project_id: 'web' }, workflow_ref: 'workflow:release@1' }];
  assert.deepEqual(filterAutomations(items, 'demo').map(item => item.id), ['automation:weekday-review']);
  assert.deepEqual(filterAutomations(items, 'release').map(item => item.id), ['automation:release']);
});

test('top-level Automations page exposes editor, history, run-now, filters, realtime refresh, and states', () => {
  const page = readFileSync(new URL('./Automations.jsx', import.meta.url), 'utf8');
  const app = readAppSource();
  for (const token of ['AutomationEditor', 'History', 'runNow', 'AutomationFilters', 'subscribeToEvents', 'AutomationState']) assert.match(page, new RegExp(token));
  assert.match(page, /createPortal\([\s\S]*document\.body/);
  assert.match(page, /useI18n\(\)/);
  assert.match(page, /automations\.field\.workflowHint/);
  assert.match(app, /currentPage === 'automations'[\s\S]*<Automations/);
  assert.doesNotMatch(app, /currentPage === 'automations'[\s\S]{0,80}<Cron/);
});

test('todo opens an unscheduled draft until project, workflow and recurrence are chosen', () => {
  const draft = inboxCronForm({ id: 'todo-12', title: '周报', goal: '整理摘要和证据' });
  assert.equal(draft.status, 'draft');
  assert.equal(draft.project_id, '');
  assert.equal(draft.workflow_ref, '');
  assert.equal(draft.trigger_expression, '');
  const form = { ...draft, project_id: 'demo', workflow_ref: 'workflow:investigate@1', trigger_expression: '0 17 * * 5' };
  const saved = automationCreatePayload(form);
  assert.equal(saved.id, 'todo-12');
  assert.equal(saved.trigger.config.task_goal, '整理摘要和证据');
  const detail = { ...DETAIL, trigger: saved.trigger };
  const editing = automationForm(detail);
  assert.equal(editing.task_goal, form.task_goal);
  assert.equal(triggerChanged(editing, detail), false);
  assert.equal(triggerUpdatePayload({ ...editing, task_goal: '' }, 4).trigger.config.task_goal, '');
});
