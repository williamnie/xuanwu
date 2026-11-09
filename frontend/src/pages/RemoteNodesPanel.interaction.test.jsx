import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';

let React; let act; let createRoot; let Panel; let store; let toast;
let root; let host; let originalFetch;

beforeAll(async () => {
  GlobalRegistrator.register({ url: 'http://localhost/' });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  originalFetch = globalThis.fetch;
  React = await import('react');
  ({ act } = React);
  ({ createRoot } = await import('react-dom/client'));
  Panel = (await import('./RemoteNodesPanel.jsx')).default;
  store = (await import('../store/dataStore.js')).useDataStore;
  toast = (await import('../store/toastStore.js')).useToastStore;
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  host?.remove();
  root = null;
  globalThis.fetch = originalFetch;
  toast.setState({ toasts: [] });
});

afterAll(async () => {
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  await GlobalRegistrator.unregister();
});

async function mount() {
  const node = { id: 'node_test', name: '工作室', online: true, info: {} };
  const writes = [];
  let fail = false;
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    const method = options.method || 'GET';
    let data = { nodes: [node] };
    if (path.endsWith('/session-hooks')) data = { installed: true, agents: [] };
    if (method !== 'GET') {
      writes.push({ path, method, body: options.body });
      if (fail) return new Response(JSON.stringify({ message: '保存失败' }), { status: 503 });
      if (method === 'PATCH') node.name = JSON.parse(options.body).name;
      else node.online = false;
      data = { node, ...(method === 'POST' ? { token: 'xwn_once' } : {}) };
    }
    return new Response(JSON.stringify(data));
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Panel />));
  return { writes, fail: () => { fail = true; } };
}

const button = text => [...host.querySelectorAll('button')].find(item => item.textContent.trim() === text);
const click = async text => { await act(async () => button(text).click()); };

test('rename saves trimmed input, updates shared labels, and cancel performs no mutation', async () => {
  const { writes } = await mount();
  await click('改名');
  await click('取消');
  expect(writes).toHaveLength(0);
  await click('改名');
  const input = host.querySelector('input');
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, '  新名称  ');
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  await act(async () => host.querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })));
  expect(writes).toEqual([{ path: '/api/nodes/node_test', method: 'PATCH', body: '{"name":"新名称"}' }]);
  expect(store.getState().nodesById.get('node_test').name).toBe('新名称');
  expect(host.querySelector('.remote-node-title').textContent).toContain('新名称');
  expect(host.querySelector('form')).toBeNull();
});

test('rotation requires confirmation, reveals a copyable command once and blocks replacement until saved', async () => {
  const { writes } = await mount();
  await click('轮换密钥');
  expect(writes).toHaveLength(0);
  await click('取消');
  expect(writes).toHaveLength(0);
  await click('轮换密钥');
  await click('确认轮换');
  expect(writes).toEqual([{ path: '/api/nodes/node_test/rotate-token', method: 'POST', body: undefined }]);
  expect(host.querySelector('.remote-nodes-command').textContent).toContain('XUANWU_NODE_TOKEN=xwn_once xuanwu node');
  expect(button('复制命令')).toBeDefined();
  expect(button('轮换密钥').disabled).toBe(true);
  expect(button('添加节点').disabled).toBe(true);
  expect(store.getState().nodesById.get('node_test').online).toBe(false);
  await click('我已保存');
  await click('刷新');
  expect(host.textContent).not.toContain('xwn_once');
});

test('a failed rotation keeps confirmation available and exposes no key', async () => {
  const backend = await mount();
  backend.fail();
  await click('轮换密钥');
  await click('确认轮换');
  expect(button('确认轮换').disabled).toBe(false);
  expect(host.querySelector('.remote-nodes-reveal')).toBeNull();
  expect(toast.getState().toasts.some(item => item.content === '保存失败')).toBe(true);
});
