import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';

let React, act, createRoot, Panel, root, container, originalFetch;
let state, calls, testError;

beforeAll(async () => {
  GlobalRegistrator.register({ url: 'http://localhost/' });
  window.localStorage.setItem('xuanwu-language', 'zh-CN');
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
  state = {
    asr_base_url: 'https://voice.example/v1',
    asr_model: 'whisper-1',
    asr_api_key_configured: true,
    tts_base_url: '',
    tts_model: 'tts-1',
    tts_voice: 'alloy',
    tts_api_key_configured: false,
    auto_speak: true,
    effective: {
      asr_enabled: true,
      asr_model: 'whisper-1',
      asr_source: 'settings',
      tts_enabled: true,
      tts_model: 'tts-1',
      tts_voice: 'alloy',
      tts_source: 'asr',
    },
  };
  calls = [];
  testError = '';
  globalThis.fetch = async (url, options = {}) => {
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : undefined;
    calls.push({ url: String(url), method, body });
    if (String(url).endsWith('/test')) {
      if (testError) return Response.json({ error: testError }, { status: 502 });
      return Response.json(
        body.target === 'asr'
          ? { ok: true, target: 'asr', model: state.asr_model || 'whisper-1' }
          : { ok: true, target: 'tts', bytes: 2048 },
      );
    }
    if (method === 'PUT') {
      const { asr_api_key, tts_api_key, ...rest } = body;
      state = {
        ...state,
        ...rest,
        asr_api_key_configured: Boolean(asr_api_key || state.asr_api_key_configured),
        tts_api_key_configured: Boolean(tts_api_key || state.tts_api_key_configured),
        effective: {
          asr_enabled: Boolean(rest.asr_base_url),
          asr_model: rest.asr_model || 'whisper-1',
          asr_source: rest.asr_base_url ? 'settings' : 'none',
          tts_enabled: Boolean(rest.tts_base_url || rest.asr_base_url),
          tts_model: rest.tts_model || 'tts-1',
          tts_voice: rest.tts_voice || 'alloy',
          tts_source: rest.tts_base_url ? 'settings' : rest.asr_base_url ? 'asr' : 'none',
        },
      };
    }
    return Response.json(state);
  };
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const mount = async () => {
  Panel = (await import('./VoiceSettingsPanel.jsx')).default;
  await act(async () => root.render(<Panel />));
};

const button = text => [...container.querySelectorAll('button')].find(el => el.textContent === text);
const click = async el => { await act(async () => el.click()); };
const change = async (el, value) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(el, value);
    el.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
};
const save = async () => {
  await act(async () => container.querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })));
};

test('loads masked credentials, preserves blank keys, and saves new keys', async () => {
  await mount();
  const passwords = [...container.querySelectorAll('input[type=password]')];
  expect(passwords.length).toBe(2);
  expect(passwords[0].value).toBe('');
  expect(container.textContent).toContain('已配置，留空不改');
  expect(container.textContent).toContain('来源：网页设置');
  expect(container.textContent).toContain('来源：复用 ASR');

  const urlInputs = [...container.querySelectorAll('input[type=url]')];
  await change(urlInputs[1], 'https://tts.example/v1');
  await change(passwords[1], 'sk-tts-new');
  await click(container.querySelector('input[type=checkbox]'));
  expect(button('测试 ASR').disabled).toBe(true);
  expect(button('测试 TTS').disabled).toBe(true);

  await save();
  expect(calls.find(c => c.method === 'PUT').body).toEqual({
    asr_base_url: 'https://voice.example/v1',
    asr_model: 'whisper-1',
    tts_base_url: 'https://tts.example/v1',
    tts_model: 'tts-1',
    tts_voice: 'alloy',
    auto_speak: false,
    tts_api_key: 'sk-tts-new',
  });
  expect(container.querySelector('input[type=checkbox]').checked).toBe(false);
  expect(passwords[1].value).toBe('');
  expect(button('测试 ASR').disabled).toBe(false);
  expect(button('测试 TTS').disabled).toBe(false);
});

test('tests ASR and TTS connectivity and shows upstream errors', async () => {
  await mount();
  await click(button('测试 ASR'));
  expect(calls.at(-1)).toMatchObject({ url: '/api/settings/voice/test', method: 'POST', body: { target: 'asr' } });
  expect(container.textContent).toContain('ASR 测试通过');

  await click(button('测试 TTS'));
  expect(calls.at(-1)).toMatchObject({ url: '/api/settings/voice/test', method: 'POST', body: { target: 'tts' } });
  expect(container.textContent).toContain('2048 字节');

  testError = 'HTTP 401: invalid api key';
  await click(button('测试 TTS'));
  expect(container.querySelector('[role=alert]').textContent).toBe(testError);
});

test('load failure disables save and allows retry', async () => {
  const fetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ message: 'load failed' }, { status: 500 });
  await mount();
  expect(container.textContent).toContain('load failed');
  expect(button('保存').disabled).toBe(true);
  globalThis.fetch = fetch;
  await click(button('重试'));
  expect(button('测试 ASR').disabled).toBe(false);
});
