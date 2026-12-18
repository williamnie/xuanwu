import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';

// 上手第 1 步：先列出要用的工具，勾选后一起装；装完自动往下走。全部为构造数据。
let React; let act; let createRoot; let OnboardingToolsStep;
let originalFetch; let root; let host;

beforeAll(async () => {
  GlobalRegistrator.register({ url: 'http://localhost/' });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  originalFetch = globalThis.fetch;
  React = await import('react');
  ({ act } = React);
  ({ createRoot } = await import('react-dom/client'));
  OnboardingToolsStep = (await import('./OnboardingToolsStep.jsx')).default;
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

const plugin = (id, name, bin, overrides = {}) => ({ id, name, requires: [{ bin, install: 'ready', install_doc: `https://example.test/${bin}`, installed: false, ...overrides }] });

/** finish：每个工具装完的结果；herdr 为 null 表示状态接口失败。 */
function toolsFetch(calls, { plugins, herdr = { needed: true, install: null }, finish = {} }) {
  const started = new Set();
  const view = bin => started.has(bin) ? { bin, state: finish[bin] || 'succeeded', output: `${bin} output` } : null;
  return async (url, options = {}) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, '');
    const method = options.method || 'GET';
    calls.push(`${method} ${path}`);
    const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (path === '/api/source-plugins') return reply({ plugins });
    if (path.endsWith('/herdr-install')) {
      if (!herdr) return reply({ message: 'boom' }, 500);
      if (method === 'POST') { started.add('herdr'); return reply({ needed: true, install: { bin: 'herdr', state: 'running', output: '$ herdr' } }); }
      return reply({ ...herdr, install: view('herdr') });
    }
    if (method === 'POST') { const { bin } = JSON.parse(options.body); started.add(bin); return reply({ install: { bin, state: 'running', output: `$ ${bin}` } }); }
    return reply({ install: view(new URLSearchParams(path.split('?')[1]).get('bin')) });
  };
}

async function open(options) {
  const calls = []; const ended = [];
  globalThis.fetch = toolsFetch(calls, options);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<OnboardingToolsStep done={false} onDone={() => ended.push('done')} onSkip={() => ended.push('skipped')} />));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  return { calls, ended };
}
const button = label => [...host.querySelectorAll('button')].find(item => item.textContent.trim() === label);
const box = bin => [...host.querySelectorAll('label')].find(item => item.textContent.includes(bin)).querySelector('input');
const poll = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 2100)); });
const BOTH = [plugin('dingtalk', '钉钉', 'dws'), plugin('feishu-user', '飞书（本人）', 'lark-cli'), plugin('jsonl-file', 'JSONL 文件', 'bun')];

test('lists every tool up front, installs only what was ticked, then moves on', async () => {
  const { calls, ended } = await open({ plugins: BOTH });
  for (const text of ['钉钉 · dws', '飞书（本人） · lark-cli', 'Claude 终端 · herdr', '不需要管理员权限']) expect(host.textContent).toContain(text);
  expect(host.querySelectorAll('input')).toHaveLength(3);
  expect(button('装上选中的').disabled).toBe(true);
  expect(calls.some(call => call.startsWith('POST'))).toBe(false);

  await act(async () => box('dws').click());
  await act(async () => box('herdr').click());
  await act(async () => button('装上选中的').click());
  expect(calls.filter(call => call.startsWith('POST'))).toEqual(['POST /api/source-plugins/dingtalk/cli-install', 'POST /api/code-agents/claude/herdr-install']);
  expect(host.querySelector('fieldset').disabled).toBe(true);
  expect(ended).toEqual([]);
  await poll();
  expect(ended).toEqual(['done']);
});

test('one failure keeps the step open with its output and can be retried', async () => {
  const { calls, ended } = await open({ plugins: BOTH, finish: { 'lark-cli': 'failed' } });
  await act(async () => box('dws').click());
  await act(async () => box('lark-cli').click());
  await act(async () => button('装上选中的').click());
  await poll();
  expect(ended).toEqual([]);
  expect(host.textContent).toContain('lark-cli output');
  expect(host.querySelector('[role="alert"]').textContent).toContain('没装上');
  expect(box('dws').disabled).toBe(true);
  await act(async () => button('装上选中的').click());
  expect(calls.filter(call => call.startsWith('POST'))).toHaveLength(3);
  expect(calls.filter(call => call.startsWith('POST')).at(-1)).toBe('POST /api/source-plugins/feishu-user/cli-install');
});

test('tools an agent already installed only need a continue; Node.js is asked for; unknown herdr state is not shown', async () => {
  const ready = [plugin('dingtalk', '钉钉', 'dws', { installed: true })];
  const first = await open({ plugins: ready, herdr: { needed: false } });
  expect(host.textContent).toContain('要用的工具都装好了');
  await act(async () => button('继续').click());
  expect(first.ended).toEqual(['done']);
  await act(async () => root.unmount());
  host.remove();

  const second = await open({ plugins: [plugin('feishu-user', '飞书（本人）', 'lark-cli', { install: 'needs_npm' })], herdr: null });
  expect(host.textContent).toContain('要先装 Node.js');
  expect(box('lark-cli').disabled).toBe(true);
  expect(host.textContent).not.toContain('herdr');
  await act(async () => button('先不装').click());
  expect(second.ended).toEqual(['skipped']);
});
