import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ContactScheduleSettingsView } from './ContactScheduleSettingsPanel.jsx';
import { formFromServer } from './contactScheduleModel.js';
import { contactTargetCandidate } from './contactTargets.js';

function state(contact = {}) {
  return {
    form: formFromServer(contact), saved: { contact, schedule: {} }, candidates: [
      contactTargetCandidate('feishu', { enabled: true, status: 'configured', default_chat_id: 'oc_example_private' }),
      contactTargetCandidate('telegram', { enabled: true, status: 'configured', default_chat_id: '123456789' }),
    ], candidateNotices: [], binding: null,
    save() {}, update() {}, updateTarget() {}, reset() {}, sendTest() {}, createBinding() {}, refreshBinding() {},
  };
}
const render = value => renderToStaticMarkup(<ContactScheduleSettingsView state={value} />);

test('without a primary target both platforms are offered while existing notifications remain explained', () => {
  const html = render(state());
  expect(html).toContain('现有通知继续按原配置发送');
  expect(html).toContain('主联系会话待选择');
  expect(html).toContain('飞书机器人');
  expect(html).toContain('Telegram');
  expect(html).toMatch(/<option value="" selected="">仅保留现有通知/);
  expect(html).toContain('原会话回复与项目通知仍保留各自的接收位置');
  expect(html).not.toContain('你的用户 ID');
});

test('a saved target without an identity can receive notices but does not claim text approval is enabled', () => {
  const html = render(state({ channel: 'telegram', chat_id: '123456789', user_id: '' }));
  expect(html).toContain('保存主联系会话即可接收通知');
  expect(html).toContain('完成本人绑定后才开启文字审批');
  expect(html).toMatch(/<button[^>]*>绑定本人<\/button>/);
  expect(html).not.toContain('本人已绑定');
});

test('bound identities stay hidden and draft target changes cannot reuse the old approval identity', () => {
  const value = state({ channel: 'telegram', chat_id: '123456789', user_id: 'private-principal-id' });
  expect(render(value)).toContain('本人已绑定');
  expect(render(value)).not.toContain('private-principal-id');
  value.form.chatId = '987654321';
  value.dirty = true;
  const html = render(value);
  expect(html).not.toContain('本人已绑定');
  expect(html).toContain('先保存修改，再绑定本人或发送测试');
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>绑定本人<\/button>/);
});

test('binding instructions expose only the one-time command and require a deliberate refresh', () => {
  const value = state({ channel: 'telegram', chat_id: '123456789', user_id: '' });
  value.binding = { command: '绑定玄武 fixture-code', expires_at: '2026-11-05T01:00:00Z' };
  const html = render(value);
  expect(html).toContain('绑定玄武 fixture-code');
  expect(html).toContain('刷新绑定状态');
  expect(html).toContain('不要转发给其他人');
  expect(html).toContain('不包含聊天回复、操作回执、定时提醒、简报和关键告警');
});

test('proactive section shows the four adjustable settings and disables them when switched off', () => {
  const html = render(state());
  for (const text of ['PROACTIVE', '等多久（分钟）', '每天最多（次）', '至少间隔（分钟）', '午间', 'value="60"', 'value="12"', 'value="30"', 'value="12:30"']) expect(html).toContain(text);
  const off = state({ proactive: { enabled: false } });
  expect(render(off)).toMatch(/disabled=""[^>]*value="60"/);
});
