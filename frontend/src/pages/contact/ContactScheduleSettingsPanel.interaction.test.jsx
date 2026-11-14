import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';

let React; let act; let createRoot; let Panel; let originalFetch; let toast;
beforeAll(async () => {
  GlobalRegistrator.register({ url: 'http://localhost/' });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  originalFetch = globalThis.fetch;
  React = await import('react');
  ({ act } = React);
  ({ createRoot } = await import('react-dom/client'));
  Panel = (await import('./ContactScheduleSettingsPanel.jsx')).default;
  toast = (await import('../../store/toastStore.js')).useToastStore;
});
afterAll(async () => {
  globalThis.fetch = originalFetch;
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  await GlobalRegistrator.unregister();
});
let container; let root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

function fakeBackend(overrides = {}) {
  const state = {
    contact: { channel: '', chat_id: '', user_id: '', daily_limit: 100, urgent_per_day: 3, notify_pending: true },
    schedule: { timezone: 'Asia/Shanghai', workdays: [1, 2, 3, 4, 5], work_start: '09:00', work_end: '19:00', morning_brief: null, evening_brief: null },
    ...overrides,
  };
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ path, method, body });
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
    if (path === '/api/integrations/feishu/settings') {
      return state.feishuFailure ? reply({ message: 'fixture unavailable' }, 503)
        : reply({ enabled: true, status: 'configured', default_chat_id: 'oc_example_private', default_user_id: 'ou_do_not_copy' });
    }
    if (path === '/api/integrations/telegram/settings') return reply({ enabled: true, status: 'configured', default_chat_id: '123456789' });
    if (path === '/api/pi/contact/settings') {
      if (method === 'PUT') state.contact = { ...state.contact, ...body, user_id: '' };
      return reply({ settings: state.contact });
    }
    if (path === '/api/pi/schedule') {
      if (method === 'PUT') state.schedule = body;
      return reply({ schedule: state.schedule, on_duty: true });
    }
    if (path === '/api/pi/contact/binding') return reply({ command: '绑定玄武 fixture-code', expires_at: '2026-11-05T01:00:00Z' });
    if (path === '/api/pi/contact/test') return reply({ status: 'queued' });
    return reply({ message: `unexpected ${method} ${path}` }, 404);
  };
  return { state, calls };
}
const flush = async () => { for (let i = 0; i < 3; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
const mount = async () => { await act(async () => root.render(<Panel />)); await flush(); };
const button = text => [...container.querySelectorAll('button')].find(element => element.textContent.trim() === text);
const click = async element => { await act(async () => element.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))); await flush(); };
const writes = calls => calls.filter(call => call.method !== 'GET');
const selectCandidate = async key => {
  const select = container.querySelector('.contact-target-settings select');
  await act(async () => {
    select.value = key;
    select.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
};
const save = async () => {
  await act(async () => container.querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })));
  await flush();
};

test('choosing an existing platform requires Save, never posts an identity, and unlocks independent binding', async () => {
  const { calls } = fakeBackend();
  await mount();
  expect(container.querySelector('.contact-target-settings select').value).toBe('');
  expect(writes(calls)).toHaveLength(0);
  await selectCandidate(JSON.stringify(['telegram', '123456789']));
  expect(writes(calls)).toHaveLength(0);
  expect(button('绑定本人').disabled).toBe(true);
  await save();
  const saved = writes(calls).find(call => call.path === '/api/pi/contact/settings');
  expect(saved.body).toMatchObject({ channel: 'telegram', chat_id: '123456789' });
  expect(saved.body).not.toHaveProperty('user_id');
  expect(button('绑定本人').disabled).toBe(false);
  expect(container.textContent).not.toContain('本人已绑定');
});

test('a failed platform lookup does not block loading or saving the other platform', async () => {
  const { calls } = fakeBackend({ feishuFailure: true });
  await mount();
  expect(container.querySelector('form')).not.toBeNull();
  expect(container.textContent).toContain('飞书机器人会话暂时读取失败');
  await selectCandidate(JSON.stringify(['telegram', '123456789']));
  await save();
  expect(writes(calls).filter(call => call.path === '/api/pi/contact/settings')).toHaveLength(1);
});

test('binding waits for an explicit inbound confirmation, refreshes via GET, and test delivery says queued', async () => {
  const { calls, state } = fakeBackend({ contact: { channel: 'telegram', chat_id: '123456789', user_id: '', daily_limit: 100, urgent_per_day: 3, notify_pending: true } });
  await mount();
  await click(button('绑定本人'));
  expect(container.textContent).toContain('绑定玄武 fixture-code');
  expect(container.textContent).not.toContain('本人已绑定');
  expect(writes(calls)).toEqual([{ method: 'POST', path: '/api/pi/contact/binding', body: {} }]);
  state.contact.user_id = 'owner-verified-by-inbound';
  await click(button('刷新绑定状态'));
  expect(container.textContent).toContain('本人已绑定');
  expect(container.textContent).not.toContain('owner-verified-by-inbound');
  expect(container.textContent).not.toContain('fixture-code');
  await click(button('发送测试'));
  expect(toast.getState().toasts.at(-1).content).toBe('测试消息已排队，等待送达');
});

test('unlimited limits disable numeric inputs and round trip through Save', async () => {
  const { state } = fakeBackend({ contact: { channel: '', daily_limit: null, urgent_per_day: null } });
  await mount();
  const numbers = () => [...container.querySelectorAll('input[type="number"]')].slice(0, 2);
  const toggles = () => ['每日上限不限', '紧急次数不限'].map(label => container.querySelector(`input[aria-label="${label}"]`));
  expect(toggles().every(input => input?.checked)).toBe(true);
  expect(numbers().every(input => input.disabled)).toBe(true);
  for (const input of toggles()) await click(input);
  expect(numbers().every(input => !input.disabled)).toBe(true);
  await save();
  expect(state.contact).toMatchObject({ daily_limit: 100, urgent_per_day: 3 });
  for (const input of toggles()) await click(input);
  await save();
  expect(state.contact).toMatchObject({ daily_limit: null, urgent_per_day: null });
  await act(async () => root.unmount());
  root = createRoot(container);
  await mount();
  expect(toggles().every(input => input.checked)).toBe(true);
  expect(numbers().every(input => input.disabled)).toBe(true);
});


test('proactive unlimited defaults, numeric choices and null survive Save and reload', async () => {
  const { state } = fakeBackend();
  await mount();
  const toggles = () => ['每天最多（次）不限', '至少间隔（分钟）不限'].map(label => container.querySelector(`input[aria-label="${label}"]`));
  expect(toggles().every(input => input?.checked)).toBe(true);
  for (const input of toggles()) await click(input);
  await save();
  expect(state.contact.proactive).toMatchObject({ event_daily_limit: 12, event_min_gap_minutes: 30 });
  for (const input of toggles()) await click(input);
  await save();
  expect(state.contact.proactive).toMatchObject({ event_daily_limit: null, event_min_gap_minutes: null });
  await act(async () => root.unmount());
  root = createRoot(container);
  await mount();
  expect(toggles().every(input => input.checked)).toBe(true);
});
