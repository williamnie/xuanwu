import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { SkillLibrarySections } from '../SkillLibraryPanel.jsx';
import { SkillLocalImportView } from './SkillLocalImportPanel.jsx';
import {
  candidateActionLabel, candidateBlocker, candidateStatus, importRequest, importResultText, skillKindOf, splitSkillsByKind,
} from './skillSectionsModel.js';

// TD-5 第 7 节 / TD-8 B3：技能页分区与本机导入。全部为构造数据。
const skill = (key, extra = {}) => ({
  key, id: key, scope: 'instance', project_id: '', enabled: true, effective_enabled: true, revision: 'r1', digest: 'abc123def4567890',
  source: { kind: 'inline' }, revisions: [{ revision: 'r1', digest: 'abc123def4567890', installed_at: '2026-11-01T00:00:00.000Z' }], ...extra,
});
const KNOWLEDGE = skill('writing-guide', { skill_kind: 'knowledge', source: { kind: 'inline', origin: { agent: 'claude', path: '/home/demo/.claude/skills/writing-guide', digest: 'd1' } } });
const EXECUTABLE = skill('ticket-intake', { skill_kind: 'executable', source: { kind: 'git', location: 'https://example.test/repo.git' } });
const LEGACY = skill('old-note');

const candidate = (name, extra = {}) => ({
  agent: 'claude', source: '~/.claude/skills', name, id: name, description: `${name} 的说明`, scope: 'instance', project_id: '',
  file_count: 2, total_bytes: 2048, status: 'new', has_runtime_manifest: false, notices: [], dropped: [], blocked: [], problems: [], importable: true, ...extra,
});
const NEW = candidate('review-notes', { dropped: [{ path: 'scripts/run.sh', reason: '脚本不导入' }] });
const UPDATE = candidate('writing-guide', { status: 'update_available', installed_key: 'writing-guide' });
const IMPORTED = candidate('done-skill', { status: 'imported', importable: false });
const SECRET = candidate('leaky', { agent: 'codex', source: '~/.codex/skills', blocked: [{ path: 'notes.md', reason: '疑似私钥' }], importable: false });
const MANIFEST = candidate('runner', { agent: 'pi', source: '~/.pi/agent/skills', has_runtime_manifest: true, notices: ['源技能带 runtime manifest；已去掉 manifest 作为知识型导入。可执行版本需按 ADR-0058 的流程安装。'], dropped: [{ path: 'manifest.json', reason: 'runtime manifest 不导入' }] });
const PROJECT = candidate('proj-rules', { agent: 'project-claude', source: 'demo/.claude/skills', scope: 'project', project_id: 'p1' });

const sections = props => renderToStaticMarkup(<SkillLibrarySections groups={splitSkillsByKind([KNOWLEDGE, EXECUTABLE, LEGACY])} onSelect={() => {}} onToggleImport={() => {}} {...props} />);
const importView = (props = {}) => renderToStaticMarkup(<SkillLocalImportView onImport={() => {}} onRescan={() => {}} state={{ loading: false, error: '', candidates: [NEW, UPDATE, IMPORTED, SECRET, MANIFEST], sources: [{ agent: 'claude', display: '~/.claude/skills' }] }} {...props} />);
const sectionOf = (html, kind) => html.slice(html.indexOf(`data-kind="${kind}"`), kind === 'knowledge' ? html.indexOf('data-kind="executable"') : undefined);

test('skills split into knowledge and executable by skill_kind; missing kind falls back to knowledge', () => {
  expect(skillKindOf(EXECUTABLE)).toBe('executable');
  expect(skillKindOf(LEGACY)).toBe('knowledge');
  const groups = splitSkillsByKind([KNOWLEDGE, EXECUTABLE, LEGACY]);
  expect(groups.knowledge.map(item => item.key)).toEqual(['writing-guide', 'old-note']);
  expect(groups.executable.map(item => item.key)).toEqual(['ticket-intake']);
});

test('library page renders two sections, import entry only in the knowledge section, no primary buttons', () => {
  const html = sections();
  expect(html.indexOf('aria-label="知识型技能"')).toBeLessThan(html.indexOf('aria-label="可执行技能"'));
  const knowledge = sectionOf(html, 'knowledge');
  const executable = sectionOf(html, 'executable');
  expect(knowledge).toContain('01 · KNOWLEDGE · 2');
  expect(knowledge).toContain('writing-guide');
  expect(knowledge).toContain('old-note');
  expect(knowledge).toContain('直接编写 · 从本机导入');
  expect(knowledge).not.toContain('ticket-intake');
  expect(knowledge).toContain('从本机导入</button>');
  expect(executable).toContain('02 · EXECUTABLE · 1');
  expect(executable).toContain('ticket-intake');
  expect(executable).not.toContain('从本机导入</button>');
  expect(html).not.toMatch(/class="btn"|btn-primary/);
});

test('import entry toggles the inline candidate list and empty sections explain how to add skills', () => {
  const open = sections({ importing: true, importPanel: <div data-testid="import-panel" /> });
  expect(open).toContain('aria-expanded="true"');
  expect(open).toContain('收起导入');
  expect(sectionOf(open, 'knowledge')).toContain('data-testid="import-panel"');
  expect(sectionOf(open, 'executable')).not.toContain('data-testid="import-panel"');
  const empty = renderToStaticMarkup(<SkillLibrarySections groups={{ knowledge: [], executable: [] }} onSelect={() => {}} onToggleImport={() => {}} />);
  expect(empty).toContain('还没有知识型技能');
  expect(empty).toContain('ADR-0058');
  expect(renderToStaticMarkup(<SkillLibrarySections groups={{ knowledge: [], executable: [] }} loading onSelect={() => {}} onToggleImport={() => {}} />)).toContain('正在读取技能库');
});

test('selected skill detail renders only in its own section', () => {
  const html = sections({ selectedKey: 'ticket-intake', detail: <div data-testid="detail" /> });
  expect(sectionOf(html, 'executable')).toContain('data-testid="detail"');
  expect(sectionOf(html, 'knowledge')).not.toContain('data-testid="detail"');
  expect(sectionOf(html, 'executable')).toContain('aria-current="true"');
});

test('import candidates show source, status, dropped files, secret blocks and manifest notice', () => {
  expect(candidateStatus(NEW).text).toBe('未导入');
  expect(candidateStatus(UPDATE)).toEqual({ text: '有更新', tone: 'warning' });
  expect(candidateStatus(IMPORTED)).toEqual({ text: '已导入', tone: 'success' });
  const html = importView();
  for (const text of ['Claude Code', 'Codex', 'Pi', '~/.claude/skills/review-notes', '2 个文件 · 2.0 KB', '未导入', '有更新', '已导入', 'review-notes 的说明']) expect(html).toContain(text);
  expect(html).toContain('丢弃的文件（1）');
  expect(html).toContain('scripts/run.sh');
  expect(html).toContain('脚本不导入');
  expect(html).toMatch(/<details class="skill-import-files is-error" open="">\s*<summary>秘密拦截（1）<\/summary>/);
  expect(html).toContain('疑似私钥');
  expect(html).toContain('可执行版本需按 ADR-0058 的流程安装');
  expect(html).toContain('5 个候选 · 3 个可导入');
  expect(html).toContain('~/.claude/skills</code>');
});

test('each candidate is imported one by one; blocked, problematic and up-to-date candidates are disabled', () => {
  expect(candidateBlocker(NEW)).toBe('');
  expect(candidateBlocker(SECRET)).toContain('秘密');
  expect(candidateBlocker(IMPORTED)).toContain('已是最新');
  expect(candidateBlocker(candidate('bad', { problems: ['SKILL.md 的 name 无效'], importable: false }))).toBe('SKILL.md 的 name 无效');
  expect(candidateActionLabel(UPDATE)).toBe('导入更新');
  const html = importView();
  const buttons = [...html.matchAll(/<button class="btn btn-secondary" data-action="import"( disabled="")?/g)].map(match => Boolean(match[1]));
  expect(buttons).toEqual([false, false, true, true, false]);
  expect(html).not.toMatch(/批量|全部导入/);
  expect(html).not.toMatch(/class="btn"|btn-primary/);
  // 正在导入时所有导入按钮都禁用，避免并发。
  const working = importView({ busy: 'claude::review-notes' });
  expect([...working.matchAll(/data-action="import" disabled=""/g)].length).toBe(5);
});

test('import request names only source and directory; project sources carry project_id', () => {
  expect(importRequest(NEW)).toEqual({ agent: 'claude', name: 'review-notes' });
  expect(importRequest(PROJECT)).toEqual({ agent: 'project-claude', name: 'proj-rules', project_id: 'p1' });
});

test('import results, empty scans and remote-access errors are explained', () => {
  expect(importResultText({ operation: 'installed', skill: { id: 'review-notes' }, copied_files: ['SKILL.md', 'a.md'], dropped: [{ path: 'x.sh', reason: '脚本' }] })).toBe('review-notes 已导入 · 复制 2 个文件 · 丢弃 1 个');
  expect(importResultText({ operation: 'unchanged', skill: { id: 'a' }, copied_files: [] })).toBe('a 内容没有变化 · 复制 0 个文件');
  const done = importView({ result: { ok: true, text: 'review-notes 已导入 · 复制 2 个文件', notices: ['提示一条'], dropped: [{ path: 'x.sh', reason: '脚本' }] } });
  expect(done).toContain('role="status"');
  expect(done).toContain('提示一条');
  expect(done).toContain('x.sh');
  const failed = importView({ result: { ok: false, text: '同一范围内已有同名技能', notices: [], dropped: [] } });
  expect(failed).toContain('skill-import-result is-error');
  expect(failed).toContain('role="alert"');
  const empty = renderToStaticMarkup(<SkillLocalImportView onImport={() => {}} onRescan={() => {}} state={{ loading: false, error: '', candidates: [], sources: [] }} />);
  expect(empty).toContain('没有找到技能');
  const remote = renderToStaticMarkup(<SkillLocalImportView onImport={() => {}} onRescan={() => {}} state={{ loading: false, error: '只能在玄武所在的这台机器上本机访问时从本机 agent 目录导入技能', candidates: [], sources: [] }} />);
  expect(remote).toContain('role="alert"');
  expect(remote).not.toContain('没有找到技能');
});
