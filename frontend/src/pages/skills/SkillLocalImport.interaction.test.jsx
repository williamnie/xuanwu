import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';

// TD-5 F9 / TD-8 B3：在 DOM 里挂载真实组件，经真实 API 客户端发请求，只在 fetch 层替换为构造的后端。
// 全部为构造数据，不读取本机任何 agent 目录。
let React; let act; let createRoot; let SkillLibraryPanel; let SkillLocalImportPanel;
let originalFetch;

beforeAll(async () => {
  GlobalRegistrator.register({ url: 'http://localhost/' });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  originalFetch = globalThis.fetch;
  React = await import('react');
  ({ act } = React);
  ({ createRoot } = await import('react-dom/client'));
  SkillLibraryPanel = (await import('../SkillLibraryPanel.jsx')).default;
  SkillLocalImportPanel = (await import('./SkillLocalImportPanel.jsx')).default;
});
afterAll(async () => {
  globalThis.fetch = originalFetch;
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  await GlobalRegistrator.unregister();
});

const candidate = (name, extra = {}) => ({
  agent: 'claude', source: '~/.claude/skills', name, id: name, description: `${name} 的说明`, scope: 'instance', project_id: '',
  file_count: 2, total_bytes: 2048, status: 'new', has_runtime_manifest: false, notices: [], dropped: [], blocked: [], problems: [], importable: true, ...extra,
});
const managed = (key, extra = {}) => ({
  key, id: key, scope: 'instance', project_id: '', enabled: true, effective_enabled: true, revision: 'r1', digest: 'abc123def4567890',
  source: { kind: 'inline' }, revisions: [{ revision: 'r1', digest: 'abc123def4567890', installed_at: '2026-11-01T00:00:00.000Z' }], skill_kind: 'knowledge', ...extra,
});
const SOURCES = [{ agent: 'claude', display: '~/.claude/skills', scope: 'instance' }, { agent: 'codex', display: '~/.codex/skills', scope: 'instance' }];

/** 构造的后端：记录每次请求，按路径返回 state 里的数据。 */
function fakeBackend(state) {
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input), 'http://localhost');
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, path: url.pathname, search: url.search, body });
    const reply = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
    if (url.pathname === '/api/pi/skill-library/local-import' && method === 'GET') {
      return state.scanError ? reply(403, { message: state.scanError }) : reply(200, { candidates: state.candidates, sources: SOURCES, server_local: false });
    }
    if (url.pathname === '/api/pi/skill-library/local-import' && method === 'POST') {
      if (state.importError) return reply(409, { message: state.importError });
      const target = state.candidates.find(item => item.agent === body.agent && item.name === body.name);
      state.candidates = state.candidates.map(item => item === target ? { ...item, status: 'imported', importable: false, installed_key: item.name } : item);
      state.installed = [...state.installed, managed(body.name, { source: { kind: 'inline', origin: { agent: body.agent, path: `/home/demo/.claude/skills/${body.name}`, digest: 'd1' } } })];
      return reply(200, { operation: 'installed', skill: { ...managed(body.name), skill_kind: 'knowledge' }, copied_files: ['SKILL.md', 'notes.md'], dropped: target.dropped, notices: [], verification: { status: 'ready' } });
    }
    if (url.pathname === '/api/pi/skill-library' && method === 'GET') return reply(200, { installed: state.installed, discovered: [], diagnostics: [] });
    if (url.pathname.startsWith('/api/pi/skill-library/') && method === 'GET') {
      const key = decodeURIComponent(url.pathname.split('/').at(-1));
      return reply(200, { skill: state.installed.find(item => item.key === key), instructions: '# demo', verification: { status: 'ready', note: '', diagnostics: [], scripts: [] } });
    }
    if (url.pathname === '/api/projects') return reply(200, []);
    if (url.pathname === '/api/nodes') return reply(200, { nodes: [] });
    return reply(404, { message: `unexpected ${method} ${url.pathname}` });
  };
  return calls;
}

let container; let root;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

const flush = async () => { for (let index = 0; index < 5; index++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
const mount = async element => { await act(async () => root.render(element)); await flush(); };
const click = async element => { await act(async () => { element.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); }); await flush(); };
const candidateItem = name => [...container.querySelectorAll('.skill-import-candidate')].find(item => item.textContent.includes(`/${name}`));
const importButton = name => candidateItem(name).querySelector('button[data-action="import"]');
const buttonByText = text => [...container.querySelectorAll('button')].find(button => button.textContent.trim() === text);
const importCalls = calls => calls.filter(call => call.path === '/api/pi/skill-library/local-import');

test('opening the import panel scans; importing one candidate sends source + directory and rescans', async () => {
  const state = { candidates: [candidate('review-notes', { dropped: [{ path: 'scripts/run.sh', reason: '脚本不导入' }] }), candidate('leaky', { agent: 'codex', source: '~/.codex/skills', blocked: [{ path: 'notes.md', reason: '疑似私钥' }], importable: false })], installed: [] };
  const calls = fakeBackend(state);
  const imported = [];
  await mount(<SkillLocalImportPanel onImported={result => { imported.push(result); }} />);

  expect(importCalls(calls)).toEqual([{ method: 'GET', path: '/api/pi/skill-library/local-import', search: '', body: undefined }]);
  expect(container.textContent).toContain('2 个候选 · 1 个可导入');
  expect(candidateItem('review-notes').textContent).toContain('未安装');
  expect(importButton('review-notes').disabled).toBe(false);
  expect(importButton('leaky').disabled).toBe(true);
  expect(candidateItem('leaky').textContent).toContain('疑似私钥');

  await click(importButton('review-notes'));
  const posts = importCalls(calls).filter(call => call.method === 'POST');
  expect(posts).toEqual([{ method: 'POST', path: '/api/pi/skill-library/local-import', search: '', body: { agent: 'claude', name: 'review-notes' } }]);
  expect(imported.map(result => result.skill.id)).toEqual(['review-notes']);
  // 导入后重新扫描：候选状态变为"已导入"且不能再导入。
  expect(importCalls(calls).filter(call => call.method === 'GET')).toHaveLength(2);
  expect(container.querySelector('[role="status"]').textContent).toContain('review-notes 已导入 · 复制 2 个文件 · 丢弃 1 个');
  expect(candidateItem('review-notes').textContent).toContain('已导入');
  expect(importButton('review-notes').disabled).toBe(true);
});

test('blocked candidates cannot be submitted even when clicked', async () => {
  const state = { candidates: [candidate('leaky', { blocked: [{ path: 'notes.md', reason: '疑似私钥' }], importable: false }), candidate('bad-name', { problems: ['SKILL.md 的 name 无效'], importable: false })], installed: [] };
  const calls = fakeBackend(state);
  await mount(<SkillLocalImportPanel />);
  await click(importButton('leaky'));
  await click(importButton('bad-name'));
  expect(importCalls(calls).filter(call => call.method === 'POST')).toEqual([]);
  expect(candidateItem('bad-name').textContent).toContain('SKILL.md 的 name 无效');
});

test('a failed import shows the backend reason and keeps the candidate importable', async () => {
  const state = { candidates: [candidate('dup')], installed: [], importError: '同一范围内已有同名技能，且不是从这个目录导入的；请先卸载或改名' };
  const calls = fakeBackend(state);
  const imported = [];
  await mount(<SkillLocalImportPanel onImported={result => imported.push(result)} />);
  await click(importButton('dup'));
  expect(importCalls(calls).filter(call => call.method === 'POST')).toHaveLength(1);
  expect(imported).toEqual([]);
  const alert = container.querySelector('.skill-import-result.is-error');
  expect(alert.getAttribute('role')).toBe('alert');
  expect(alert.textContent).toContain('同一范围内已有同名技能');
  // 失败不触发重新扫描，按钮恢复可点。
  expect(importCalls(calls).filter(call => call.method === 'GET')).toHaveLength(1);
  expect(importButton('dup').disabled).toBe(false);
});

test('a denied scan is reported and lists no candidates', async () => {
  fakeBackend({ candidates: [], installed: [], scanError: '只能在玄武所在的这台机器上本机访问时从本机 agent 目录导入技能' });
  await mount(<SkillLocalImportPanel />);
  expect(container.querySelector('[role="alert"]').textContent).toContain('只能在玄武所在的这台机器上本机访问');
  expect(container.querySelectorAll('.skill-import-candidate')).toHaveLength(0);
});

test('skill page: candidates are expanded by default; installation moves the row into the installed section', async () => {
  const state = { candidates: [candidate('review-notes')], installed: [managed('ticket-intake', { skill_kind: 'executable', source: { kind: 'git', location: 'https://example.test/repo.git' } })] };
  const calls = fakeBackend(state);
  await mount(<SkillLibraryPanel />);

  const knowledge = () => container.querySelector('[data-kind="knowledge"]');
  const executable = () => container.querySelector('[data-kind="executable"]');
  expect(knowledge().textContent).toContain('还没有知识型技能');
  expect(executable().textContent).toContain('ticket-intake');
  expect(importCalls(calls)).toHaveLength(1);
  expect(container.textContent).toContain('读取的是玄武所在机器上的目录');
  expect(buttonByText('从本机导入')).toBeUndefined();
  expect(importButton('review-notes').textContent).toContain('安装');

  const libraryLoads = () => calls.filter(call => call.path === '/api/pi/skill-library' && call.method === 'GET').length;
  const before = libraryLoads();
  await click(importButton('review-notes'));
  expect(libraryLoads()).toBe(before + 1);
  const list = knowledge().querySelector('.skill-library-list');
  expect(list.textContent).toContain('review-notes');
  expect(list.textContent).toContain('直接编写 · 从本机导入');
  expect(list.querySelector('button.active').textContent).toContain('review-notes');
  expect(calls.some(call => call.path === '/api/pi/skill-library/review-notes')).toBe(true);
  // 导入的技能不提供 inline 编辑，提示改源文件后导入更新。
  expect(knowledge().textContent).toContain('从本机导入：/home/demo/.claude/skills/review-notes');
  expect(buttonByText('编辑内容')).toBeUndefined();
  expect(executable().textContent).not.toContain('review-notes');

  expect(candidateItem('review-notes')).toBeUndefined();
});

test('selected candidates install sequentially and blocked candidates cannot be selected', async () => {
  const state = { candidates: [candidate('first'), candidate('second'), candidate('secret', { blocked: [{ path: 'key.md', reason: '秘密' }] })], installed: [] };
  const calls = fakeBackend(state);
  await mount(<SkillLibraryPanel />);
  const checkbox = name => candidateItem(name).querySelector('input[type="checkbox"]');
  expect(checkbox('secret').disabled).toBe(true);
  await click(checkbox('first'));
  await click(checkbox('second'));
  await click(buttonByText('安装所选（2）'));
  expect(importCalls(calls).filter(call => call.method === 'POST').map(call => call.body.name)).toEqual(['first', 'second']);
  expect(candidateItem('first')).toBeUndefined();
  expect(candidateItem('second')).toBeUndefined();
  expect(container.querySelector('[aria-label="已安装的知识型技能"]').textContent).toContain('first');
  expect(container.querySelector('[aria-label="已安装的知识型技能"]').textContent).toContain('second');
});

test('prefixed discovered skills match imported candidates and builtin repo skills are not flagged as unsupported', async () => {
  const state = {
    candidates: [candidate('brainstorming', { agent: 'codex-superpowers', source: '~/.codex/superpowers/skills' })],
    installed: [],
  };
  fakeBackend(state);
  await mount(
    <SkillLocalImportPanel
      installed={[]}
      discovered={[
        { id: 'superpowers:brainstorming', name: 'brainstorming', description: 'desc', source_path: 'codex-superpowers:brainstorming/SKILL.md' },
        { id: 'jev-assist', name: 'jev-assist', description: 'builtin', source_path: 'repo:skills/jev-assist/SKILL.md' },
      ]}
    />
  );
  expect(container.querySelectorAll('.skill-import-candidate')).toHaveLength(1);
  expect(container.textContent).not.toContain('此目录暂不支持本机导入');
});

test('category tabs, group select-all and sticky import bar install selected skills in one click', async () => {
  const state = {
    candidates: [
      candidate('dingtalk-doc', { category: 'dingtalk', summary: '钉钉在线文档读写。', sources_found: ['~/.claude/skills/dingtalk-doc', '~/.agents/skills/dingtalk-doc'] }),
      candidate('dingtalk-mail', { category: 'dingtalk', summary: '钉钉邮箱读写与搜索。' }),
      candidate('chrome-use', { category: 'browser', summary: '控制真实 Chrome 浏览器。' }),
    ],
    installed: [],
  };
  const calls = fakeBackend(state);
  await mount(<SkillLibraryPanel />);
  expect(container.querySelectorAll('[role="tab"]')).toHaveLength(3);
  expect(container.textContent).toContain('+1 个重复目录');
  // 切到钉钉办公分类并全选当前，再点底部一键导入条。
  const dingtalkTab = [...container.querySelectorAll('[role="tab"]')].find(tab => tab.textContent.includes('钉钉办公'));
  await click(dingtalkTab);
  expect(container.querySelectorAll('.skill-import-candidate')).toHaveLength(2);
  await click(buttonByText('全选当前'));
  expect(container.querySelector('.skill-import-bar').textContent).toContain('已选 2 个技能');
  const beforeLibraryLoads = calls.filter(call => call.path === '/api/pi/skill-library' && call.method === 'GET').length;
  await click(buttonByText('一键导入所选（2）'));
  expect(importCalls(calls).filter(call => call.method === 'POST').map(call => call.body.name)).toEqual(['dingtalk-doc', 'dingtalk-mail']);
  // 批量安装结束后只刷新一次技能库，避免安装过程中上方列表反复重排抖动。
  expect(calls.filter(call => call.path === '/api/pi/skill-library' && call.method === 'GET').length).toBe(beforeLibraryLoads + 1);
});
