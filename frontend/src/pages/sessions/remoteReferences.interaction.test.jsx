import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';

let React; let act; let createRoot; let useSelectors; let ToastContainer; let toastStore; let NewSessionWorkspace; let SessionComposer;
let originalFetch; let root; let host; let state;
const remote = { id: 'remote', node_id: 'node_test', cwd: 'node://node_test:/repo', provider: 'codex', provider_capabilities: ['sessions'] };
const local = { ...remote, id: 'local', node_id: '', cwd: '/repo' };

beforeAll(async () => {
  GlobalRegistrator.register({ url: 'http://localhost/' });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  originalFetch = globalThis.fetch;
  React = await import('react');
  ({ act } = React);
  ({ createRoot } = await import('react-dom/client'));
  useSelectors = (await import('./useSessionPageSelectors.js')).default;
  NewSessionWorkspace = (await import('./NewSessionWorkspace.jsx')).default;
  SessionComposer = (await import('./SessionComposer.jsx')).default;
  ToastContainer = (await import('../../components/ToastContainer.jsx')).default;
  toastStore = (await import('../../store/toastStore.js')).useToastStore;
});
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  host?.remove();
  root = null;
  toastStore.setState({ toasts: [] });
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  await GlobalRegistrator.unregister();
});

function Harness({ project, mode }) {
  const [prompt, setPrompt] = React.useState('');
  const [refs, setRefs] = React.useState([]);
  const result = useSelectors({ projects: [project], projectId: project.id, prompt: mode === 'new' ? prompt : '',
    promptReferences: refs, message: mode === 'message' ? prompt : '', messageReferences: refs,
    selectedId: mode === 'message' ? 'session-1' : '', selectedSession: mode === 'message' ? { cwd: project.cwd } : null });
  React.useEffect(() => { state = result; }, [result]);
  return <><ToastContainer />{mode === 'message' ? <SessionComposer
    value={prompt} onChange={setPrompt} settings={{ provider: 'codex' }} onSettingChange={() => {}} models={[]}
    selectedId="session-1" onSubmit={() => {}} suggestions={result.sessionComposerSuggestions}
    referenceDetails={result.messageReferenceDetails} onAttachReference={ref => setRefs(current => [...current, ref])}
    onSuggestionContextChange={result.onMessageReferenceContextChange}
  /> : <NewSessionWorkspace selectedProject={project} prompt={prompt} setPrompt={setPrompt} promptReferences={refs} setPromptReferences={setRefs}
    sessionComposerSuggestions={result.sessionComposerSuggestions} newSessionReferenceDetails={result.newSessionReferenceDetails}
    newSessionReferenceValidation={result.newSessionReferenceValidation} sessionSettings={{ provider: 'codex' }}
    onSuggestionContextChange={result.onPromptReferenceContextChange} models={[]} sessionProjects={[project]}
    providerOptions={[{ id: 'codex' }]} handleSettingChange={() => {}} projectId={project.id}
  />}</>;
}
async function settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 180)); }); }
async function render(project, text = '', mode = 'new') {
  if (!root) { host = document.createElement('div'); document.body.append(host); root = createRoot(host); }
  await act(async () => root.render(<Harness project={project} mode={mode} />));
  await settle();
  await type(text);
}
async function type(text, position = text.length + 1) {
  await act(async () => {
    const editor = document.querySelector('[contenteditable]').editor;
    editor.commands.setContent(text, { contentType: 'markdown' });
    editor.commands.setTextSelection(position);
  });
  await settle();
}
function fakeFiles(calls, offline = false) {
  globalThis.fetch = async url => {
    if (String(url).startsWith('/api/nodes')) return new Response(JSON.stringify({ nodes: [] }));
    calls.push(String(url));
    return new Response(JSON.stringify(offline ? { message: '节点 node_test 离线，无法读取文件引用，请连接节点后重试' }
      : { files: [{ path: 'src/node.txt', size_bytes: 20 }], folders: [] }), { status: offline ? 503 : 200 });
  };
}

test('remote @ loads file suggestions, while local bare @ keeps its existing behavior', async () => {
  const calls = [];
  fakeFiles(calls);
  await render(local, '@');
  expect(calls).toHaveLength(0);
  await render(remote, '@');
  expect(calls[0]).toContain('/api/projects/remote/references/search');
  expect(state.sessionComposerSuggestions.find(item => item.id === 'file-src/node.txt')?.reference.path).toBe('src/node.txt');
});

test('remote lookup failure displays the node offline reason through the existing toast', async () => {
  fakeFiles([], true);
  for (const theme of ['light', 'dark']) {
    document.documentElement.dataset.theme = theme;
    await render(remote, '@file src');
    expect(host.textContent).toContain('节点 node_test 离线');
    expect(state.sessionComposerSuggestions.filter(item => item.reference?.type === 'file')).toEqual([]);
  }
});

for (const mode of ['new', 'message']) {
  for (const trigger of ['@', '@file', '@file ', '@file src']) test(`${mode} session searches at middle caret for ${trigger} and preserves following text`, async () => {
    const calls = []; fakeFiles(calls);
    await render(remote, '', mode);
    await type('前文  后续文字', '前文 '.length + 1);
    await act(async () => document.querySelector('[contenteditable]').editor.commands.insertContent(trigger));
    await settle();
    const request = new URL(calls.at(-1), 'http://localhost');
    expect(request.searchParams.get('query') || '').toBe(trigger.endsWith('src') ? 'src' : '');
    const option = document.querySelector('[role="option"]');
    expect(option?.textContent).toContain('src/node.txt');
    await act(async () => option.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })));
    expect(document.querySelector('[aria-label="Attached references"]')?.textContent).toContain('src/node.txt');
    expect(document.querySelector('[contenteditable]').textContent).toBe('前文  后续文字');
  });
  test(`${mode} session reports offline at a middle caret and refreshes on selection alone`, async () => {
    const calls = []; fakeFiles(calls, true);
    await render(remote, '', mode);
    const text = '前文 @file src 后续文字';
    await type(text, '前文 @file src'.length + 1);
    expect(new URL(calls.at(-1), 'http://localhost').searchParams.get('query') || '').toBe('src');
    expect(host.textContent).toContain('节点 node_test 离线');
    await act(async () => document.querySelector('[contenteditable]').editor.commands.setTextSelection('前文 @file '.length + 1));
    await settle();
    expect(new URL(calls.at(-1), 'http://localhost').searchParams.get('query') || '').toBe('');
    expect(document.querySelector('[contenteditable]').textContent).toBe(text);
  });
}
