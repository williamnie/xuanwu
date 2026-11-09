import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';

let React; let act; let createRoot; let WorkEditorDialog; let originalFetch; let root; let host;
const project = { id: 'remote', name: '节点项目', provider: 'codex', node_id: 'node_test', cwd: 'node://node_test:/repo' };
const local = { ...project, id: 'local', node_id: '', cwd: '/repo' };
let calls; let saved; let lookupOffline; let saveOffline;

beforeAll(async () => {
  GlobalRegistrator.register({ url: 'http://localhost/' });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  originalFetch = globalThis.fetch;
  React = await import('react'); ({ act } = React);
  ({ createRoot } = await import('react-dom/client'));
  WorkEditorDialog = (await import('./WorkEditorDialog.jsx')).default;
});
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  host?.remove(); root = null;
  globalThis.fetch = originalFetch;
});
afterAll(async () => { delete globalThis.IS_REACT_ACT_ENVIRONMENT; await GlobalRegistrator.unregister(); });

function backend() {
  calls = []; saved = null; lookupOffline = false; saveOffline = false;
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input); const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : undefined;
    calls.push({ url, method, body });
    const reply = (value, status = 200) => new Response(JSON.stringify(value), { status });
    if (url.startsWith('/api/nodes')) return reply({ nodes: [] });
    if (url.startsWith('/api/agent-profiles')) return reply([]);
    if (url.startsWith('/api/providers')) return reply([{ id: 'codex', submittable: true, capabilities: { issueExecution: true } }]);
    if (url.includes('/references/search')) return lookupOffline
      ? reply({ message: '节点 node_test 离线，无法读取文件引用' }, 503)
      : reply({ files: [{ path: 'src/node.txt', size_bytes: 20 }], folders: [] });
    if (url.startsWith('/api/works')) return saveOffline
      ? reply({ message: '节点 node_test 离线，无法读取文件引用' }, 503)
      : reply({ work: { id: 'xw:work:issues:1', ...body } });
    return reply({ message: `unexpected ${url}` }, 404);
  };
}
async function settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 180)); }); }
async function mount(mode = 'create', selected = project, projects = [selected]) {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  const work = { id: 'xw:work:issues:1', goal: '原任务', owner: { project_id: selected.id }, revision: 3, type: 'engineering_task', status: 'triage' };
  await act(async () => root.render(<WorkEditorDialog mode={mode} projects={projects} initialProject={selected.id}
    work={work} onClose={() => {}} onSaved={value => { saved = value; }} />));
  await settle();
}
async function type(text, position) {
  await act(async () => {
    const editor = document.querySelector('[contenteditable]').editor;
    editor.commands.setContent(text, { contentType: 'markdown' });
    editor.commands.setTextSelection(position ?? editor.state.doc.content.size - 1);
  });
  await settle();
}
async function attach() {
  const option = document.querySelector('[role="option"]');
  expect(option?.textContent).toContain('src/node.txt');
  await act(async () => option.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })));
  expect(document.querySelector('[aria-label="Attached references"]')?.textContent).toContain('src/node.txt');
}
async function submit() {
  await act(async () => document.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  await settle();
}

for (const mode of ['create', 'edit']) test(`actual Work editor ${mode} searches, selects and submits remote references`, async () => {
  backend(); await mount(mode); await type('处理任务 @'); await attach(); await submit();
  const request = calls.find(call => call.method === (mode === 'edit' ? 'PATCH' : 'POST'));
  expect(request.url).toBe(mode === 'edit' ? '/api/works/xw%3Awork%3Aissues%3A1' : '/api/works');
  expect(request.body.goal.trim()).toBe('处理任务');
  expect(request.body.references).toEqual([expect.objectContaining({ type: 'file', path: 'src/node.txt' })]);
  if (mode === 'edit') expect(request.body.expected_revision).toBe(3);
  expect(saved).not.toBeNull();
});

for (const mode of ['create', 'edit']) for (const trigger of ['@', '@file', '@file ', '@file src']) {
  test(`Work ${mode} queries ${trigger} at middle caret and retains trailing text when selecting`, async () => {
    backend(); await mount(mode);
    await type('前文  后续文字', '前文 '.length + 1);
    await act(async () => document.querySelector('[contenteditable]').editor.commands.insertContent(trigger));
    await settle();
    const request = calls.findLast(call => call.url.includes('/references/search'));
    expect(new URL(request.url, 'http://localhost').searchParams.get('query') || '').toBe(trigger.endsWith('src') ? 'src' : '');
    await attach(); await submit();
    expect(calls.find(call => call.method === (mode === 'edit' ? 'PATCH' : 'POST')).body.goal).toBe('前文  后续文字');
  });
}

test('Work middle caret reports offline and moving the caret changes the query without changing text', async () => {
  backend(); await mount(); lookupOffline = true;
  const text = '前文 @file src 后续文字';
  await type(text, '前文 @file src'.length + 1);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('离线');
  expect(new URL(calls.findLast(call => call.url.includes('/references/search')).url, 'http://localhost').searchParams.get('query') || '').toBe('src');
  lookupOffline = false;
  await act(async () => document.querySelector('[contenteditable]').editor.commands.setTextSelection('前文 @file '.length + 1));
  await settle();
  expect(new URL(calls.findLast(call => call.url.includes('/references/search')).url, 'http://localhost').searchParams.get('query') || '').toBe('');
  expect(document.querySelector('[contenteditable]').textContent).toBe(text);
  await attach();
  expect(document.querySelector('[contenteditable]').textContent).toBe('前文 src 后续文字');
});

test('lookup and save offline errors are visible and preserve the draft and selection', async () => {
  backend(); await mount(); lookupOffline = true; await type('任务 @');
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('离线');
  lookupOffline = false; await type('任务 @src'); await attach();
  saveOffline = true; await submit();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('离线');
  expect(document.querySelector('[contenteditable]').textContent).toContain('任务');
  expect(document.querySelector('[aria-label="Attached references"]')?.textContent).toContain('src/node.txt');
  expect(saved).toBeNull();
});

test('switching to a local project drops remote references and leaves local save payload unchanged', async () => {
  backend(); await mount('create', project, [project, local]); await type('任务 @'); await attach();
  const select = document.querySelector('select');
  await act(async () => { select.value = 'local'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await settle(); await type('本机任务 @'); await submit();
  expect(document.querySelector('[aria-label="Attached references"]')).toBeNull();
  expect(calls.filter(call => call.url.includes('/projects/local/references'))).toEqual([]);
  const request = calls.find(call => call.method === 'POST');
  expect(request.body.project_id).toBe('local');
  expect(request.body.references).toBeUndefined();
  expect(request.body.goal).toBe('本机任务 @');
});
