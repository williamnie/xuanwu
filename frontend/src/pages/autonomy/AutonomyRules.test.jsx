import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { AutonomyRulesTable, AutonomySettingsBar, StandingInstructions } from './AutonomyRulesPanel.jsx';
import {
  actionLabel, autoRuleCount, autonomyRuleRows, replaceRule, settingsDirty, settingsDraft, settingsPayload,
} from './autonomyRulesModel.js';

// TD-5 第 7 节：放权规则表。全部为构造数据。
const noop = () => {};
const RULES = [
  { id: 1, action_type: 'reminder.create', source: 'demo-im', scope_kind: 'chat', scope_key: '3', label: '甲（单聊）', mode: 'ask', streak: 2, auto_runs: 0, releasable: true, explicit: false, last_auto_at: '' },
  { id: 2, action_type: 'message.reply_send', source: 'demo-im', scope_kind: 'chat', scope_key: '3', label: '甲（单聊）', mode: 'ask', streak: 4, auto_runs: 0, releasable: false, explicit: false, last_auto_at: '' },
  { id: 3, action_type: 'issue.create', source: 'demo-im', scope_kind: 'source', scope_key: '', label: 'demo-im（整个来源）', mode: 'auto', streak: 0, auto_runs: 6, releasable: true, explicit: true, last_auto_at: '2026-11-01T02:00:00.000Z' },
];
const barProps = { draft: settingsDraft({ enabled: true, daily_cap: 30 }), ready: true, dirty: false, onChange: noop, onSave: noop, onRequestReset: noop, onCancelReset: noop, onConfirmReset: noop };

test('table: seven columns, explicit rules first, counters and mode select', () => {
  const html = renderToStaticMarkup(<AutonomyRulesTable onModeChange={noop} rules={RULES} />);
  for (const text of ['动作', '来源', '范围', '当前模式', '连续批准', '自动次数', '最近一次', '建提醒', '代回复', '建 triage issue', 'demo-im（整个来源）', '会话 · 3', '整个来源']) {
    expect(html).toContain(text);
  }
  expect(html.indexOf('建 triage issue')).toBeLessThan(html.indexOf('建提醒'));
  expect(html).not.toContain('btn-primary');
});

test('locked actions cannot be switched to auto from the table', () => {
  const html = renderToStaticMarkup(<AutonomyRulesTable onModeChange={noop} rules={[RULES[1]]} />);
  expect(html).toMatch(/<option disabled="" value="auto">自动<\/option>/);
  const open = renderToStaticMarkup(<AutonomyRulesTable onModeChange={noop} rules={[RULES[0]]} />);
  expect(open).toMatch(/<option value="auto">自动<\/option>/);
});

test('settings bar: master switch, daily cap, secondary save and a danger reset that needs confirmation', () => {
  const html = renderToStaticMarkup(<AutonomySettingsBar {...barProps} autoCount={1} />);
  for (const text of ['允许按规则自动执行', 'DAILY CAP', '保存', '全部改回问我']) expect(html).toContain(text);
  expect(html).toContain('class="btn btn-secondary is-danger"');
  expect(html).not.toContain('btn-primary');
  expect(html).not.toContain('确认改回');
  const confirming = renderToStaticMarkup(<AutonomySettingsBar {...barProps} autoCount={1} confirmingReset />);
  expect(confirming).toContain('role="alertdialog"');
  expect(confirming).toContain('把 1 条自动规则全部改回问我？');
  expect(confirming).toContain('确认改回');
});

test('reset is disabled when nothing is on auto', () => {
  const html = renderToStaticMarkup(<AutonomySettingsBar {...barProps} autoCount={0} />);
  expect(html).toMatch(/<button class="btn btn-secondary is-danger" disabled=""/);
});

test('empty table explains where rules come from', () => {
  expect(renderToStaticMarkup(<AutonomyRulesTable onModeChange={noop} rules={[]} />)).toContain('还没有放权规则');
});

test('model: sorting, labels, settings payload and merge', () => {
  expect(autonomyRuleRows(RULES).map(rule => rule.id)).toEqual([3, 2, 1]);
  expect(actionLabel('calendar.create')).toBe('calendar.create');
  expect(autoRuleCount(RULES)).toBe(1);
  expect(settingsPayload({ enabled: false, daily_cap: ' 12 ' })).toEqual({ payload: { enabled: false, daily_cap: 12 } });
  for (const cap of ['', '-1', '1001', '2.5', 'abc']) expect(settingsPayload({ enabled: true, daily_cap: cap }).error).toBeTruthy();
  expect(settingsDirty({ enabled: true, daily_cap: '30' }, { enabled: true, daily_cap: 30 })).toBe(false);
  expect(settingsDirty({ enabled: false, daily_cap: '30' }, { enabled: true, daily_cap: 30 })).toBe(true);
  expect(settingsDirty({ enabled: true, daily_cap: '30' }, null)).toBe(false);
  expect(replaceRule(RULES, { id: 1, mode: 'deny' }).find(rule => rule.id === 1).mode).toBe('deny');
});

test('unlimited is the default, round trips null and remains distinct from zero', () => {
  expect(settingsDraft(null).daily_cap).toBe('unlimited');
  expect(settingsDraft({ daily_cap: null }).daily_cap).toBe('unlimited');
  expect(settingsPayload({ enabled: true, daily_cap: 'unlimited' })).toEqual({ payload: { enabled: true, daily_cap: null } });
  expect(settingsPayload({ enabled: true, daily_cap: '0' }).payload.daily_cap).toBe(0);
  expect(settingsDirty(settingsDraft({ daily_cap: null }), { daily_cap: null })).toBe(false);
  expect(settingsDirty({ enabled: true, daily_cap: '0' }, { daily_cap: null })).toBe(true);
});

test('settings bar offers unlimited with a disabled numeric input', () => {
  const html = renderToStaticMarkup(<AutonomySettingsBar {...barProps} draft={{ enabled: true, daily_cap: 'unlimited' }} />);
  expect(html).toContain('不限');
  expect(html).toMatch(/aria-label="每日自动上限"[^>]*disabled=""/);
});

test('standing instructions: scope sentence, last use, mode and revoke; modes without an action stay off', () => {
  const item = { id: 1, text: '以后同事A发来分支或提交，我直接「部署到 Dev」', person_name: '同事A', action_label: '部署到 Dev', mode: 'auto', uses: 2, last_used_at: '2026-12-04T02:00:00.000Z' };
  const html = renderToStaticMarkup(<StandingInstructions items={[item]} onModeChange={noop} onRevoke={noop} />);
  for (const text of [item.text, '用过 2 次', '直接做', '先问我', '不用管', '撤销']) expect(html).toContain(text);
  expect(html).not.toContain('btn-primary');
  const ignored = renderToStaticMarkup(<StandingInstructions items={[{ ...item, action_label: '', mode: 'ignore', uses: 0, last_used_at: '' }]} onModeChange={noop} onRevoke={noop} />);
  expect(ignored).toContain('还没用到过');
  expect(ignored).toMatch(/<option disabled="" value="auto">/);
});
