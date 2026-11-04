import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';

// TD-5 第 7 节：在 DOM 里挂载真实的分拣调试面板，经真实 API 客户端发请求，只在 fetch 层替换为构造的后端。
// 全部为构造数据，不含真实会话、联系人或私人导出。
let React; let act; let createRoot; let TriageDebugPanel;
let originalFetch;

beforeAll(async () => {
  GlobalRegistrator.register({ url: 'http://localhost/' });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  originalFetch = globalThis.fetch;
  React = await import('react');
  ({ act } = React);
  ({ createRoot } = await import('react-dom/client'));
  TriageDebugPanel = (await import('./TriageDebugPanel.jsx')).default;
});
afterAll(async () => {
  globalThis.fetch = originalFetch;
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  await GlobalRegistrator.unregister();
});

const summary = (id, extra = {}) => ({
  id, chat: { id: 3, label: 'demo-chat', chat_key: 'c-3', source: 'demo-im', chat_type: 'direct' }, trigger: 'quiet_window', status: 'applied',
  model: 'demo-model', prompt_version: 'inbox.triage.prompt.v1', input_tokens: 420, output_tokens: 80, error: '', conclusions: ['reply_draft'],
  predicted: 'reply_draft', message_count: 2, annotatable: true, annotation: null, created_at: '2026-10-31T09:00:00.000Z', updated_at: '2026-10-31T09:00:01.000Z', ...extra,
});
const detailOf = run => ({
  run: { ...run, prefilter: {} },
  input: {
    bundle_id: 9, window: {}, token_budget: 6000, tokens: { total: 420 }, trimmed: { prior_messages: 1 }, memory_ids: [], project: null,
    messages: [
      { ref: 'm0', event_id: 10, actor: 'demo-a', occurred_at: '2026-10-31T08:59:00.000Z', summary: '上文一句', to_triage: false },
      { ref: 'm1', event_id: 11, actor: 'demo-a', occurred_at: '2026-10-31T09:00:00.000Z', summary: '周五前能给反馈吗？', to_triage: true },
    ],
  },
  output: { model_output: { decisions: [], summary: '要反馈' }, notes: ['decision 0: ok'], raw: [], validation: run.status === 'failed' ? 'failed' : 'passed' },
  decisions: run.status === 'failed' ? [] : [{ id: 21, conclusion: 'reply_draft', reason: '对方在等反馈', event_ids: [11], status: 'active' }],
});

/** 构造的后端：记录每次请求，按路径返回 state 里的数据。 */
function fakeBackend(state) {
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input), 'http://localhost');
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, path: url.pathname, search: url.search, body });
    const reply = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
    if (url.pathname === '/api/pi/inbox/triage-runs' && method === 'GET') {
      const status = url.searchParams.get('status');
      return reply(200, { items: state.runs.filter(run => !status || run.status === status), has_more: false, next_before: null });
    }
    const match = /^\/api\/pi\/inbox\/triage-runs\/(\d+)(\/annotation)?$/.exec(url.pathname);
    if (match) {
      const run = state.runs.find(item => item.id === Number(match[1]));
      if (!match[2] && method === 'GET') return reply(200, detailOf(run));
      if (match[2] && method === 'PUT') {
        if (state.saveError) return reply(400, { message: state.saveError });
        const annotation = { ...body, predicted_conclusion: run.predicted, event_ids: [11], actor: 'operator', created_at: 't', updated_at: 't' };
        state.runs = state.runs.map(item => item === run ? { ...item, annotation } : item);
        return reply(201, { annotation });
      }
      if (match[2] && method === 'DELETE') {
        state.runs = state.runs.map(item => item === run ? { ...item, annotation: null } : item);
        return reply(200, { removed: true });
      }
    }
    if (url.pathname === '/api/pi/inbox/chats') return reply(200, [{ id: 3, label: 'demo-chat', chat_key: 'c-3' }]);
    if (url.pathname === '/api/projects') return reply(200, [{ id: 'demo-project', name: 'Demo' }]);
    if (url.pathname === '/api/nodes') return reply(200, { nodes: [] });
    return reply(404, { message: `unexpected ${method} ${url.pathname}` });
  };
  return calls;
}

let container; let root;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

const flush = async () => { for (let index = 0; index < 6; index++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
const mount = async () => { await act(async () => root.render(React.createElement(TriageDebugPanel))); await flush(); };
const click = async element => { await act(async () => { element.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); }); await flush(); };
const choose = async (element, value) => {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set;
    setter.call(element, value);
    element.dispatchEvent(new window.Event(element.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
  await flush();
};
const action = name => container.querySelector(`button[data-action="${name}"]`);
const field = name => container.querySelector(`[name="${name}"]`);
const alerts = () => [...container.querySelectorAll('[role="alert"]')].map(node => node.textContent);
const annotationCalls = calls => calls.filter(call => call.path.endsWith('/annotation'));

test('shows the selected run input, output, validation and tokens', async () => {
  fakeBackend({ runs: [summary(7)] });
  await mount();
  const text = container.textContent;
  expect(text).toContain('demo-chat');
  expect(text).toContain('420 / 80');
  expect(text).toContain('420 / 6000');
  expect(text).toContain('周五前能给反馈吗？');
  expect(text).toContain('裁掉 1 条上文');
  expect(text).toContain('对方在等反馈');
  expect(text).toContain('decision 0: ok');
  expect(text).toContain('校验通过');
  expect([...container.querySelectorAll('.triage-snapshot li')].map(item => item.dataset.role)).toEqual(['CONTEXT', 'SEGMENT']);
  // 本区块没有主色实底按钮（spec 0.3 / TD-5 第 7 节）。
  expect(container.querySelectorAll('.btn-primary')).toHaveLength(0);
});

test('form validation blocks invalid annotations without calling the API', async () => {
  const calls = fakeBackend({ runs: [summary(7)] });
  await mount();
  await click(action('annotate'));
  const conclusion = field('expected_conclusion');
  expect([...conclusion.options].find(option => option.value === 'reply_draft').disabled).toBe(true);
  expect(field('expected_project').disabled).toBe(true);

  await click(action('save'));
  expect(alerts()).toContain('选择你期望的结论');

  await choose(conclusion, 'triage_issue');
  expect(field('expected_project').disabled).toBe(false);
  await click(action('save'));
  expect(alerts()).toContain('交给玄武做的事需要选择项目');
  expect(field('expected_project').getAttribute('aria-invalid')).toBe('true');

  await choose(field('expected_project'), 'demo-project');
  await choose(field('note'), 'x'.repeat(201));
  await click(action('save'));
  expect(alerts().some(text => text.includes('备注不能超过 200 字'))).toBe(true);
  expect(annotationCalls(calls)).toHaveLength(0);
});

test('saving a valid annotation sends the payload and shows it; removing it clears it', async () => {
  const calls = fakeBackend({ runs: [summary(7)] });
  await mount();
  await click(action('annotate'));
  await choose(field('expected_conclusion'), 'triage_issue');
  await choose(field('expected_project'), 'demo-project');
  await choose(field('note'), '  这是工程活 ');
  await click(action('save'));
  expect(annotationCalls(calls)).toEqual([{ method: 'PUT', path: '/api/pi/inbox/triage-runs/7/annotation', search: '', body: { expected_conclusion: 'triage_issue', expected_project: 'demo-project', note: '这是工程活' } }]);
  expect(container.textContent).toContain('判断错了：玄武判为「回复草稿」，期望「待确认 issue」');
  expect(container.querySelector('.triage-run-item').textContent).toContain('LABELED');

  // 改标注时切到非 issue 结论，项目随之清空。
  await click(action('annotate'));
  expect(field('expected_conclusion').value).toBe('triage_issue');
  await choose(field('expected_conclusion'), 'ignore');
  expect(field('expected_project').value).toBe('');
  await click(action('cancel'));

  await click(action('remove'));
  expect(annotationCalls(calls).at(-1)).toMatchObject({ method: 'DELETE', path: '/api/pi/inbox/triage-runs/7/annotation' });
  expect(container.querySelector('.triage-annotation').dataset.state).toBe('empty');
  expect(container.querySelector('.triage-run-item').textContent).not.toContain('LABELED');
});

test('server rejection stays in the form; runs without conclusions cannot be labelled', async () => {
  const state = { runs: [summary(8, { status: 'failed', predicted: '', conclusions: [], annotatable: false, message_count: 0 }), summary(7)], saveError: '期望结论与玄武的判断相同；判断没错不用标注' };
  const calls = fakeBackend(state);
  await mount();
  expect(container.textContent).toContain('不能标注');
  expect(action('annotate')).toBeNull();

  const items = [...container.querySelectorAll('.triage-run-item')];
  await click(items[1]);
  await click(action('annotate'));
  await choose(field('expected_conclusion'), 'ignore');
  await click(action('save'));
  expect(annotationCalls(calls)).toHaveLength(1);
  expect(alerts()).toContain('期望结论与玄武的判断相同；判断没错不用标注');
  expect(field('expected_conclusion')).not.toBeNull();
});

test('status filter is sent to the API', async () => {
  const calls = fakeBackend({ runs: [summary(7), summary(8, { status: 'failed', annotatable: false, predicted: '' })] });
  await mount();
  await choose(container.querySelector('select[aria-label="按状态筛选"]'), 'failed');
  const listCalls = calls.filter(call => call.path === '/api/pi/inbox/triage-runs');
  expect(listCalls.at(-1).search).toBe('?status=failed');
  expect(container.querySelectorAll('.triage-run-item')).toHaveLength(1);
});
