import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';

let React, act, createRoot, Panel, root, container, originalFetch;
let state, calls, testError;
beforeAll(async () => {
  GlobalRegistrator.register({ url: 'http://localhost/' });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  originalFetch = globalThis.fetch;
  React = await import('react');
  ({ act } = React);
  ({ createRoot } = await import('react-dom/client'));
});
afterAll(async () => {
  globalThis.fetch = originalFetch;
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  await GlobalRegistrator.unregister();
});
beforeEach(() => {
  state = { enabled: true, provider: 'tavily', endpoint: '', api_key_configured: true };
  calls = []; testError = '';
  globalThis.fetch = async (url, options = {}) => {
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : undefined;
    calls.push({ url: String(url), method, body });
    if (String(url).endsWith('/test')) return Response.json(testError ? { error: testError } : { count: 3 }, { status: testError ? 502 : 200 });
    if (method === 'PUT') {
      const { api_key, ...settings } = body;
      state = { ...state, ...settings, api_key_configured: Boolean(api_key || state.api_key_configured) };
    }
    return Response.json(state);
  };
  container = document.createElement('div'); document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
const mount = async () => {
  Panel = (await import('./WebSearchSettingsPanel.jsx')).default;
  await act(async () => root.render(<Panel />));
};
const button = text => [...container.querySelectorAll('button')].find(el => el.textContent === text);
const click = async el => { await act(async () => el.click()); };
const change = async (selector, value) => {
  await act(async () => {
    const el = container.querySelector(selector);
    const prototype = el.tagName === 'SELECT' ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(el, value);
    el.dispatchEvent(new window.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
};
const save = async () => { await act(async () => container.querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))); };

test('loads masked credentials and preserves blank key when saving and reloading', async () => {
  await mount();
  expect(container.querySelector('input[type=password]').value).toBe('');
  expect(container.textContent).toContain('已配置');
  await click(container.querySelector('input[type=checkbox]'));
  await save();
  expect(calls.find(call => call.method === 'PUT').body).toEqual({ enabled: false, provider: 'tavily', endpoint: '' });
  await act(async () => root.unmount()); root = createRoot(container); await mount();
  expect(container.querySelector('input[type=checkbox]').checked).toBe(false);
  expect(container.querySelector('input[type=password]').value).toBe('');
  expect(container.textContent).toContain('已配置');
});
test('offers all providers and requires endpoints only for SearXNG and custom', async () => {
  await mount();
  expect([...container.querySelectorAll('option')].map(el => el.value)).toEqual(['tavily', 'brave', 'searxng', 'custom']);
  for (const provider of ['brave', 'searxng', 'custom', 'tavily']) {
    await change('select', provider);
    expect(container.querySelector('input[type=url]').required).toBe(['searxng', 'custom'].includes(provider));
  }
});
test('saves new credentials, clears the password, and prevents testing stale drafts', async () => {
  await mount();
  await change('select', 'custom');
  await change('input[type=url]', 'https://search.example');
  await change('input[type=password]', 'fixture-key');
  expect(button('测试').disabled).toBe(true);
  await save();
  expect(calls.find(call => call.method === 'PUT').body).toEqual({ enabled: true, provider: 'custom', endpoint: 'https://search.example', api_key: 'fixture-key' });
  expect(container.querySelector('input[type=password]').value).toBe('');
  expect(button('测试').disabled).toBe(false);
});
test('test posts to the saved-settings endpoint and displays count or original error', async () => {
  await mount(); await click(button('测试'));
  expect(calls.at(-1)).toMatchObject({ url: '/api/settings/web-search/test', method: 'POST' });
  expect(container.textContent).toContain('3 条');
  testError = 'quota exhausted 原文 <unsafe>';
  await click(button('测试'));
  expect(container.querySelector('[role=alert]').textContent).toBe(testError);
  expect(container.querySelector('unsafe')).toBeNull();
});
test('load failure disables writes and can be retried', async () => {
  const fetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ message: 'load failed' }, { status: 500 });
  await mount();
  expect(container.textContent).toContain('load failed');
  expect(button('保存').disabled).toBe(true);
  globalThis.fetch = fetch; await click(button('重试'));
  expect(button('测试').disabled).toBe(false);
});
