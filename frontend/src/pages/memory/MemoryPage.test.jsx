import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryCard, NoteSourceList } from './MemoryCard.jsx';
import { MemoryImportView } from './MemoryImportPanel.jsx';
import { MemoryBulkBar, MemoryFilters } from './MemoryToolbar.jsx';
import { authorityLabel, bulkConfirmTargets, bulkDisableTargets, DEFAULT_FILTERS, historyRows, importEdits, inferredChatId, listFilter, memoryActions, memoryCategory, memorySource, scopeText, statusOf } from './memoryPageModel.js';
import { filterImportCandidates, importGroupCounts, importPreview, importProjectOptions, NO_PROJECT } from './memoryImportModel.js';

// TD-9 第 3、4 节：记忆页。全部为构造数据，不含任何真实会话或导出内容。
const base = {
  scope: 'global', scope_id: 'runner', source_type: 'manual', source_id: 'settings', pinned: 0, disabled: 0,
  occurrence_count: 1, last_seen_at: '2026-10-30T08:00:00.000Z', created_at: '2026-10-29T08:00:00.000Z',
  expires_at: '', managed_by: '', citation_type: '', citation_id: '', citation_label: '', citation_url: '', revision: 3,
};
const MANAGED = {
  ...base, id: 'm-managed', kind: 'workflow', category: 'procedure', authority: 'user_explicit',
  content: 'demo-im 里任何会话引起的建提醒，可以直接建，不用问我。', managed_by: 'autonomy_rule',
  source_type: 'autonomy_rule', source_id: '7', citation_type: 'autonomy_rule', citation_id: '7', citation_label: '放权规则 #7',
};
const INFERRED = {
  ...base, id: 'm-inferred', kind: 'person_fact', category: 'fact', authority: 'source_inferred', content: '甲习惯周五下午对账。',
  scope: 'person', scope_id: 'demo-im:甲', source_type: 'inbox_triage', source_id: 'demo-im',
  citation_type: 'inbox_chat', citation_id: '42#e1,e2', citation_label: '甲（单聊）',
};
const EXPLICIT = { ...base, id: 'm-explicit', kind: 'decision', authority: 'user_explicit', content: '发布前先跑冒烟测试。', scope: 'project', scope_id: 'p1' };
const IMPORTED = {
  ...base, id: 'm-import', kind: 'workflow', authority: 'user_explicit', content: '先读设计文档再动手。',
  source_type: 'import:claude_code', citation_type: 'file', citation_id: '/home/demo/.claude/projects/x/memory/a.md', citation_label: '/home/demo/.claude/projects/x/memory/a.md',
};
const EVIDENCE = { ...base, id: 'm-evidence', kind: 'resolution', authority: 'evidence_backed', content: '构建失败先清缓存。', citation_type: 'issue', citation_id: '12', citation_url: 'https://example.test/issues/12' };

const render = (item, props = {}) => renderToStaticMarkup(<MemoryCard item={item} {...props} />);
const actionsIn = html => [...html.matchAll(/data-action="([a-z]+)"/g)].map(match => match[1]);

test('managed memory only offers revoke (plus history), never edit / disable / forget', () => {
  expect(memoryActions(MANAGED)).toEqual(['revoke']);
  const html = render(MANAGED);
  expect(actionsIn(html)).toEqual(['revoke', 'history']);
  expect(html).toContain('撤销');
  expect(html).not.toContain('<textarea');
  for (const text of ['停用', '遗忘', '确认', '否决', '保存']) expect(html).not.toContain(`${text}</button>`);
  expect(html).toContain('受管');
  expect(html).toContain('放权规则 #7');
  // 规则已回到问我（记忆已停用）时没有可执行的操作。
  expect(memoryActions({ ...MANAGED, disabled: 1 })).toEqual([]);
});

test('inferred memory offers confirm / reject / disable / pin with editable body', () => {
  expect(memoryActions(INFERRED)).toEqual(['confirm', 'reject', 'disable', 'pin']);
  const html = render(INFERRED);
  expect(actionsIn(html)).toEqual(['confirm', 'reject', 'disable', 'pin', 'history']);
  expect(html).toContain('<textarea');
  expect(html).toContain('待确认');
  expect(html).toContain('推断');
  expect(html).not.toContain('撤销');
  expect(html).not.toContain('遗忘');
  // 先编辑再确认：按钮文案提示会带上改后的正文。
  expect(render(INFERRED, { draft: '甲习惯周五上午对账。' })).toContain('改后确认');
});

test('regular memories: edit, disable / enable, pin and forget; all card buttons are secondary', () => {
  expect(memoryActions(EXPLICIT)).toEqual(['save', 'disable', 'pin', 'forget']);
  expect(memoryActions({ ...EXPLICIT, disabled: 1, pinned: 1 })).toEqual(['save', 'enable', 'forget']);
  const html = render(EXPLICIT);
  expect(html).not.toContain('btn-primary');
  expect(html).toMatch(/<button class="btn btn-secondary" data-action="save" disabled=""/);
  expect(render(EXPLICIT, { draft: '发布前先跑完整测试。' })).toMatch(/data-action="save" type="button"/);
});

test('cards show layer, authority, scope and source per TD-9 3.2', () => {
  expect(authorityLabel('user_explicit')).toBe('我说的');
  expect(authorityLabel('evidence_backed')).toBe('经验');
  expect(authorityLabel('advisory')).toBe('旧记录');
  expect(memoryCategory({ kind: 'debugging_pattern' })).toBe('procedure');
  expect(memoryCategory({ kind: 'decision' })).toBe('episode');
  const inferred = render(INFERRED);
  for (const text of ['事实', '人 · 甲', 'demo-im · 甲（单聊） · 2026-10-29', '出现 1 次']) expect(inferred).toContain(text);
  expect(inferred).toContain('class="pi-memory-link"');
  expect(inferredChatId(INFERRED)).toBe(42);
  expect(memorySource(INFERRED)).toMatchObject({ kind: 'inbox', chatId: 42 });
  expect(memorySource(IMPORTED)).toMatchObject({ kind: 'import', text: '/home/demo/.claude/projects/x/memory/a.md' });
  expect(memorySource(EVIDENCE)).toMatchObject({ kind: 'evidence', url: 'https://example.test/issues/12' });
  expect(memorySource({ ...EVIDENCE, citation_url: 'javascript:alert(1)' }).url).toBe('');
  expect(scopeText(EXPLICIT, [{ id: 'p1', name: '演示项目' }])).toBe('项目 · 演示项目');
  expect(scopeText({ scope: 'inbox_chat', scope_id: '42', citation_label: '甲（单聊）' })).toBe('会话 · 甲（单聊）');
  expect(scopeText(MANAGED)).toBe('全局');
  expect(statusOf({ ...EXPLICIT, expires_at: '2026-01-01T00:00:00.000Z' }, new Date('2026-11-01T00:00:00Z')).id).toBe('expired');
});

test('filters: layer tabs, authority / scope / status selects and the pending quick filter', () => {
  const html = renderToStaticMarkup(<MemoryFilters filters={{ ...DEFAULT_FILTERS, category: 'fact' }} onChange={() => {}} pendingCount={3} />);
  for (const text of ['全部', '事实', '情景', '程序', '我说的', '推断', '经验', '旧记录', '全局', '项目', '人', '会话', '生效', '已停用', '已过期', '待确认 3']) {
    expect(html).toContain(text);
  }
  expect(html).toMatch(/aria-selected="true"[^>]*>事实</);
  expect(listFilter({ ...DEFAULT_FILTERS, q: '  对账 ', status: 'pending_review' })).toEqual({ q: '对账', status: 'pending_review', hideImported: '1' });
});

test('bulk: confirm-all targets only inferred memories, disable-all skips managed; both need a second confirmation', () => {
  const items = [MANAGED, INFERRED, EXPLICIT, { ...INFERRED, id: 'm-inferred-off', disabled: 1 }];
  expect(bulkConfirmTargets(items).map(item => item.id)).toEqual(['m-inferred']);
  expect(bulkDisableTargets(items).map(item => item.id)).toEqual(['m-inferred', 'm-explicit']);
  const props = { confirmCount: 1, disableCount: 2, onCancel: () => {}, onConfirm: () => {}, onRequest: () => {} };
  const idle = renderToStaticMarkup(<MemoryBulkBar {...props} />);
  expect(idle).toContain('全部确认 · 1');
  expect(idle).not.toContain('alertdialog');
  const confirming = renderToStaticMarkup(<MemoryBulkBar {...props} confirming="confirm" />);
  expect(confirming).toContain('role="alertdialog"');
  expect(confirming).toContain('1 条推断记忆全部确认');
  expect(confirming).not.toContain('btn-primary');
});

test('history rows show newest revision first', () => {
  const rows = historyRows([
    { memory_id: 'a', revision: 1, operation: 'created', recorded_at: '2026-10-01T00:00:00Z', snapshot: { content: '旧', authority: 'source_inferred' } },
    { memory_id: 'a', revision: 2, operation: 'confirmed', recorded_at: '2026-10-02T00:00:00Z', snapshot: { content: '新', authority: 'user_explicit' } },
  ]);
  expect(rows.map(row => [row.revision, row.authority, row.at])).toEqual([[2, '我说的', '2026-10-02'], [1, '推断', '2026-10-01']]);
  expect(render(EXPLICIT, { history: { entries: [] } })).toContain('还没有历史记录');
});

test('import: candidates are accepted or ignored one by one; blocked ones cannot be imported', () => {
  const candidate = { id: 5, origin: 'codex', file: '/home/demo/.codex/memories/MEMORY.md', section: 'User preferences', content: '用中文回复。', suggested_kind: 'user_preference', project_hint: '' };
  const blocked = { id: 6, origin: 'claude_code', file: '/home/demo/.claude/projects/x/memory/b.md', section: '', content: '[redacted]', suggested_kind: 'workflow', block_reason: 'looks like a secret' };
  const html = renderToStaticMarkup(<MemoryImportView onAction={() => {}} onDraftChange={() => {}} onRescan={() => {}} state={{ loading: false, error: '', candidates: [candidate], blocked: [blocked], serverLocal: false }} />);
  for (const text of ['Codex', 'MEMORY.md', 'User preferences', '收进来', '忽略', '读取的是服务器上的目录', 'looks like a secret', '勾选筛选出的 1 条']) expect(html).toContain(text);
  expect(actionsIn(html)).toEqual(['accept', 'ignore']);
  expect(html).not.toContain('btn-primary');
  expect(html).not.toMatch(/全部(收进来|导入)/);
  expect(importEdits(candidate, undefined)).toEqual({});
  expect(importEdits(candidate, { content: ' 用中文回复，简短。 ', kind: 'workflow' })).toEqual({ content: '用中文回复，简短。', kind: 'workflow' });
});

test('import filters: preferences first, history tasks separate, by project and keyword; long text folds', () => {
  const candidates = [
    { id: 1, section: '偏好', content: '用中文回复', project_hint: '' },
    { id: 2, section: '历史任务 · 部署 dev', content: 'x'.repeat(400), project_hint: '/Users/demo/Documents/acme/movo-web' },
    { id: 3, section: '历史任务 · 修登录', content: '修了登录页', project_hint: '/Users/demo/Documents/acme/movo-web/' },
    { id: 4, section: '通用技巧', content: '先跑测试', project_hint: '/Users/demo/Documents/acme/farpane' },
  ];
  expect(importGroupCounts(candidates)).toEqual({ core: 2, history: 2, '': 4 });
  expect(filterImportCandidates(candidates, { group: 'core', project: '', q: '' }).map(c => c.id)).toEqual([1, 4]);
  expect(filterImportCandidates(candidates, { group: 'history', project: 'movo-web', q: '登录' }).map(c => c.id)).toEqual([3]);
  expect(filterImportCandidates(candidates, { group: '', project: NO_PROJECT, q: '' }).map(c => c.id)).toEqual([1]);
  expect(importProjectOptions(candidates).map(option => option.label)).toEqual(['movo-web · 2', 'farpane · 1', '不属于项目 · 1']);
  expect(importPreview('x'.repeat(400)).clipped).toBe(true);
  expect(importPreview('x'.repeat(400), true)).toEqual({ text: 'x'.repeat(400), clipped: false });
  expect(importPreview('短')).toEqual({ text: '短', clipped: false });
});

test('project notes: editable, show their sources, never ask for confirmation; imported sources only toggle', () => {
  const note = { ...base, id: 'm-note', kind: 'project_note', category: 'project_note', authority: 'source_inferred', scope: 'project', scope_id: 'p1',
    content: '对账前先锁表\n什么时候用：改结算时', source_type: 'project_notes', citation_type: 'import_candidates', citation_id: '3,9', citation_label: '结算' };
  expect(memoryActions(note)).toEqual(['save', 'disable', 'pin']);
  expect(statusOf(note).id).toBe('active');
  const html = render(note);
  expect(html).toContain('依据 2 条笔记');
  expect(html).not.toContain('待确认');
  const raw = { ...note, id: 'm-raw', kind: 'agent_memory', category: 'imported', source_type: 'agent_memory_import' };
  expect(memoryActions(raw)).toEqual(['disable']);
  expect(bulkConfirmTargets([note, raw, INFERRED])).toEqual([INFERRED]);
  expect(listFilter(DEFAULT_FILTERS)).toEqual({ hideImported: '1' });
  expect(listFilter({ ...DEFAULT_FILTERS, category: 'project_note', scopeId: 'p1' })).toEqual({ category: 'project_note', scopeId: 'p1' });
  const sources = renderToStaticMarkup(<NoteSourceList rows={[{ id: 3, origin: 'codex', section: '教训', content: '没锁表，对账翻倍', gone: 1 }]} />);
  expect(sources).toContain('没锁表，对账翻倍');
  expect(sources).toContain('源文件里已没有');
  const filters = renderToStaticMarkup(<MemoryFilters filters={{ ...DEFAULT_FILTERS, category: 'project_note' }} onChange={() => {}} projects={[{ id: 'p1', name: '商店' }]} />);
  expect(filters).toContain('商店');
  expect(filters).not.toContain('AUTHORITY');
});
