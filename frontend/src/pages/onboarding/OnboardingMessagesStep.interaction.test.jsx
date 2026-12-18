import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';

// 上手第 3 步：缺命令行工具（如钉钉的 dws）时先告诉用户去装，不去调会被拒绝的安装接口。全部为构造数据。
let React; let act; let createRoot; let OnboardingMessagesStep;
let originalFetch; let root; let host;

beforeAll(async () => {
  GlobalRegistrator.register({ url: 'http://localhost/' });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  originalFetch = globalThis.fetch;
  React = await import('react');
  ({ act } = React);
  ({ createRoot } = await import('react-dom/client'));
  OnboardingMessagesStep = (await import('./OnboardingMessagesStep.jsx')).default;
});
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  host?.remove();
  root = null;
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  await GlobalRegistrator.unregister();
});

const DINGTALK = { id: 'dingtalk', name: '钉钉', installed: false, enabled: false, requires: [{ bin: 'dws', install_doc: 'https://example.test/dws' }], settings: [] };
const JSONL = { id: 'jsonl-file', name: 'JSONL 文件', installed: false, enabled: false, requires: [], settings: [] };

test('missing CLI shows install instructions before any install call; dev-only sources are not offered', async () => {
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, '');
    calls.push(`${options.method || 'GET'} ${path}`);
    const body = path === '/api/source-plugins' ? { plugins: [DINGTALK, JSONL] }
      : path.endsWith('/checks') ? { requires_missing: ['dws'], auth: { status: 'unauthorized' }, updates: [] }
        : {};
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<OnboardingMessagesStep done={false} onDone={() => {}} onSkip={() => {}} />));
  const buttons = () => [...host.querySelectorAll('button')].map(button => button.textContent.trim());
  expect(buttons()).toEqual(['钉钉', '先不接']);

  await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent.trim() === '钉钉').click());
  expect(host.textContent).toContain('还要先装一个小工具：dws');
  expect(host.querySelector('a[href="https://example.test/dws"]')?.textContent).toBe('安装说明');
  expect(buttons()).toContain('装好了，再试一次');
  expect(calls.some(call => call.endsWith('/install'))).toBe(false);
});

// 一键安装：按固定顺序回放接口结果；轮询间隔 2s，用真实计时器等一轮。
function installFetch(calls, { finish }) {
  let installed = false;
  return async (url, options = {}) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, '');
    const method = options.method || 'GET';
    calls.push(`${method} ${path}`);
    const reply = body => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    const plugin = { ...DINGTALK, requires: [{ ...DINGTALK.requires[0], install: 'ready' }], auth: { login: true } };
    if (path === '/api/source-plugins') return reply({ plugins: [plugin] });
    if (path.endsWith('/checks')) return reply({ requires_missing: installed ? [] : ['dws'], auth: { status: 'unauthorized' }, updates: [] });
    if (path.includes('/cli-install') && method === 'POST') return reply({ install: { bin: 'dws', state: 'running', output: '$ curl install.sh | sh' } });
    if (path.includes('/cli-install')) { installed = finish === 'succeeded'; return reply({ install: { bin: 'dws', state: finish, output: `${finish} output` } }); }
    if (path.endsWith('/install')) return reply({ ...plugin, installed: true });
    if (path.endsWith('/login')) return reply({ login: { state: 'running', output: 'scan this code' } });
    return reply({});
  };
}

async function openAndInstall(finish) {
  const calls = [];
  globalThis.fetch = installFetch(calls, { finish });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<OnboardingMessagesStep done={false} onDone={() => {}} onSkip={() => {}} />));
  const click = label => act(async () => [...host.querySelectorAll('button')].find(button => button.textContent.trim() === label).click());
  await click('钉钉');
  expect(host.textContent).toContain('我可以直接帮你装上');
  expect(calls.some(call => call.startsWith('POST'))).toBe(false);
  await click('帮我装上');
  expect(calls).toContain('POST /api/source-plugins/dingtalk/cli-install');
  expect(host.textContent).toContain('$ curl install.sh | sh');
  expect([...host.querySelectorAll('button')].find(button => button.textContent.trim() === '帮我装上').disabled).toBe(true);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 2100)); });
  return calls;
}

test('one click installs the missing CLI and continues straight to sign-in', async () => {
  const calls = await openAndInstall('succeeded');
  expect(calls).toContain('POST /api/source-plugins/dingtalk/install');
  expect(calls).toContain('POST /api/source-plugins/dingtalk/login');
  expect(host.textContent).toContain('scan this code');
});

test('a failed install shows the output and can be retried', async () => {
  const calls = await openAndInstall('failed');
  expect(host.textContent).toContain('failed output');
  expect(host.querySelector('[role="alert"]').textContent).toContain('没装上');
  expect([...host.querySelectorAll('button')].find(button => button.textContent.trim() === '帮我装上').disabled).toBe(false);
  expect(calls).not.toContain('POST /api/source-plugins/dingtalk/install');
});
