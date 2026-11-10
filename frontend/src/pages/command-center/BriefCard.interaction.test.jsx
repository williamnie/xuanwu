import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';

let React; let act; let createRoot; let BriefCard; let eventsApi;
let originalFetch; let originalSubscribe; let originalInterval; let originalClearInterval;
let host; let root; let event; let reconnect; let unsubscribed; let intervals;

beforeAll(async () => {
  GlobalRegistrator.register({ url: 'http://localhost/' });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  originalFetch = globalThis.fetch;
  originalInterval = window.setInterval;
  originalClearInterval = window.clearInterval;
  React = await import('react');
  ({ act } = React);
  ({ createRoot } = await import('react-dom/client'));
  BriefCard = (await import('./BriefCard.jsx')).default;
  ({ eventsApi } = await import('../../api/events.js'));
  originalSubscribe = eventsApi.subscribeToEvents;
});

beforeEach(() => {
  event = undefined;
  reconnect = undefined;
  unsubscribed = false;
  intervals = new Map();
  eventsApi.subscribeToEvents = (onEvent, _onError, onOpen) => {
    event = onEvent;
    reconnect = onOpen;
    return () => { unsubscribed = true; };
  };
  window.setInterval = (callback, delay) => { intervals.set(delay, callback); return delay; };
  window.clearInterval = id => intervals.delete(id);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  eventsApi.subscribeToEvents = originalSubscribe;
  window.setInterval = originalInterval;
  window.clearInterval = originalClearInterval;
  globalThis.fetch = originalFetch;
});

afterAll(async () => {
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  await GlobalRegistrator.unregister();
});

const brief = (id = 1) => ({
  id, kind: 'manual', body: `简报正文 ${id}`, read_at: '', created_at: new Date().toISOString(),
  generated_by: 'facts_only', delivery_status: 'not_delivered', facts: {},
});
const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

function backend() {
  const state = { brief: brief(), calls: [], read: null, list: null, fail: false };
  globalThis.fetch = async (input, init = {}) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    const method = init.method || 'GET';
    state.calls.push({ path, method, signal: init.signal });
    if (path === '/api/pi/briefs' && method === 'GET') {
      if (state.list) return state.list();
      return state.fail ? reply({ message: '暂时离线' }, 503) : reply({ briefs: [state.brief] });
    }
    if (path.endsWith('/read')) {
      if (state.read) return state.read();
      state.brief = { ...state.brief, read_at: '2026-11-10T04:00:00Z' };
      return reply({ brief: state.brief });
    }
    if (path === '/api/pi/briefs' && method === 'POST') {
      state.brief = { ...brief(state.brief.id + 1), ...state.generated };
      return reply({ brief: state.brief }, 201);
    }
    if (path === '/api/pi/memory') return reply([]);
    return reply({ message: `unexpected ${method} ${path}` }, 404);
  };
  return state;
}

const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
const mount = async () => { await act(async () => root.render(<BriefCard />)); await flush(); };
const button = text => [...host.querySelectorAll('button')].find(item => item.textContent.trim() === text);
const trigger = async action => { await act(async () => action()); await flush(); };
const click = text => trigger(() => button(text).click());
const feedChanged = () => trigger(() => event?.({ type: 'app.feed_changed' }));

test('phone read collapses an already expanded Web brief and history remains readable', async () => {
  const state = backend();
  await mount();
  await click('展开全文');
  state.brief = { ...state.brief, read_at: '2026-11-10T04:00:00Z' };
  await feedChanged();
  expect(Boolean(host.querySelector('.brief-card'))).toBe(false);
  expect(Boolean(host.querySelector('.brief-card-read'))).toBe(true);
  await click('展开');
  await feedChanged();
  expect(host.textContent).toContain('简报正文 1');
  expect(Boolean(button('已读'))).toBe(false);
  state.brief = brief(2);
  await feedChanged();
  expect(host.textContent).toContain('简报正文 2');
  expect(Boolean(host.querySelector('.is-collapsed'))).toBe(true);
  expect(Boolean(button('已读'))).toBe(true);
});

test('reconnect, focus, visible-page recovery and polling refresh the shared read state', async () => {
  const state = backend();
  await mount();
  expect(intervals.has(30_000)).toBe(true);
  const recoveries = [
    () => reconnect(),
    () => window.dispatchEvent(new window.Event('focus')),
    () => document.dispatchEvent(new window.Event('visibilitychange')),
    () => intervals.get(30_000)(),
  ];
  for (const recover of recoveries) {
    state.brief = { ...brief(state.brief.id + 1), ...state.generated };
    await feedChanged();
    expect(Boolean(button('已读'))).toBe(true);
    state.brief = { ...state.brief, read_at: '2026-11-10T04:00:00Z' };
    await trigger(recover);
    expect(Boolean(host.querySelector('.brief-card'))).toBe(false);
  }
});

test('an older GET cannot restore unread state after a Web read succeeds', async () => {
  const state = backend();
  await mount();
  const oldBrief = { ...state.brief };
  const pending = deferred();
  state.list = () => pending.promise;
  await feedChanged();
  const request = state.calls.at(-1);
  state.list = null;
  await click('已读');
  await trigger(() => pending.resolve(reply({ briefs: [oldBrief] })));
  expect(request.signal.aborted).toBe(true);
  expect(Boolean(host.querySelector('.brief-card'))).toBe(false);
});

test('a delayed read of the previous brief cannot replace a newer brief', async () => {
  const state = backend();
  await mount();
  const oldBrief = { ...state.brief, read_at: '2026-11-10T04:00:00Z' };
  const pending = deferred();
  state.read = () => pending.promise;
  await click('已读');
  state.brief = brief(2);
  await feedChanged();
  await click('展开全文');
  await trigger(() => pending.resolve(reply({ brief: oldBrief })));
  expect(host.textContent).toContain('简报正文 2');
  expect(Boolean(button('已读'))).toBe(true);
  expect(Boolean(host.querySelector('.is-collapsed'))).toBe(false);
});

test('refresh and write failures retain the current brief, and later refresh recovers', async () => {
  const state = backend();
  await mount();
  state.fail = true;
  await feedChanged();
  expect(host.textContent).toContain('简报正文 1');
  state.read = () => reply({ message: '暂时离线' }, 503);
  await click('已读');
  expect(Boolean(button('已读'))).toBe(true);
  state.fail = false;
  state.brief = { ...state.brief, read_at: '2026-11-10T04:00:00Z' };
  await feedChanged();
  expect(Boolean(host.querySelector('.brief-card'))).toBe(false);
});

test('generating a brief shows the latest server state and expands its body', async () => {
  backend();
  await mount();
  await click('手动生成');
  expect(host.textContent).toContain('简报正文 2');
  expect(Boolean(host.querySelector('.is-collapsed'))).toBe(false);
});

test('unrelated events do not fetch and unmount cleans up pending reads and subscriptions', async () => {
  const state = backend();
  await mount();
  const count = state.calls.length;
  await trigger(() => event?.({ type: 'issue.log' }));
  expect(state.calls).toHaveLength(count);
  const pending = deferred();
  state.list = () => pending.promise;
  await feedChanged();
  const request = state.calls.at(-1);
  await act(async () => root.unmount());
  expect(unsubscribed).toBe(true);
  expect(intervals.size).toBe(0);
  expect(request.signal.aborted).toBe(true);
  await trigger(() => pending.resolve(reply({ briefs: [state.brief] })));
});

test('手动生成并投递到 App 时，成功提示写明投递目标', async () => {
  const state = backend();
  state.generated = { delivery_status: 'app_delivered' };
  const { useToastStore } = await import('../../store/toastStore.js');
  await mount();
  await click('手动生成');
  expect(useToastStore.getState().toasts.at(-1)?.content).toBe('简报已生成并发到手机 App');
});
