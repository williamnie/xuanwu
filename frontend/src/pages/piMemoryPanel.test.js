import assert from 'node:assert/strict';
import { readLocalizedSource as readFileSync } from '../../test-support/localizedSource.js';
import test from 'node:test';

const clientSource = readFileSync(new URL('../api/piMemoryClient.js', import.meta.url), 'utf8');
const panelSource = readFileSync(new URL('./PiMemoryPanel.jsx', import.meta.url), 'utf8');
const formSource = readFileSync(new URL('./memory/MemoryCreateForm.jsx', import.meta.url), 'utf8');
const sectionsSource = readFileSync(new URL('./AssistantSettingsSections.jsx', import.meta.url), 'utf8');
const assistantSource = readFileSync(new URL('./assistant/Assistant.jsx', import.meta.url), 'utf8');

test('raw memory and import live in settings · advanced (personal-agent-experience 3), not on the circle page', () => {
  assert.match(sectionsSource, /memory: <PiMemoryPanel navigateTo=\{navigateTo\} onOpenImport=\{\(\) => onSectionChange\?\.\('memory-import'\)\} \/>/);
  assert.match(sectionsSource, /'memory-import': <MemoryImportPanel \/>/);
  assert.doesNotMatch(assistantSource, /PiMemoryPanel|MemoryImportPanel/);
  assert.doesNotMatch(panelSource, /MemoryImportPanel/);
});

test('client covers TD-9 list filters, confirm / reject, history, export and the import endpoints', () => {
  for (const name of ['list', 'create', 'pin', 'forget', 'enable', 'disable', 'update', 'confirm', 'reject', 'history', 'exportMarkdown', 'batch']) {
    assert.match(clientSource, new RegExp(`\\b${name}:`), name);
  }
  for (const param of ['category', 'authority', 'scope', 'status', 'q']) assert.match(clientSource, new RegExp(`addParam\\(params, '${param}'`));
  assert.match(clientSource, /\/api\/pi\/memory\/export\?format=markdown&include_disabled=/);
  assert.match(clientSource, /\/api\/pi\/memory\/import\/scan/);
  assert.match(clientSource, /\/api\/pi\/memory\/import\/candidates\?status=/);
  assert.match(clientSource, /\/accept`/);
  assert.match(clientSource, /\/ignore`/);
  assert.doesNotMatch(clientSource, /promote:\s*\(id\)/);
  // 不提供不经筛选的批量入库入口（TD-9 4.3）。
  assert.doesNotMatch(clientSource, /import\/(?:all|bulk|batch)/);
});

test('managed memory revoke goes through the autonomy rule API; no browser dialogs', () => {
  assert.match(panelSource, /if \(name === 'revoke'\) return autonomyRulesApi\.setMode\(item\.source_id, 'ask'\)/);
  assert.match(panelSource, /piMemoryApi\.confirm\(item\.id/);
  assert.match(panelSource, /piMemoryApi\.reject\(item\.id/);
  assert.doesNotMatch(panelSource, /window\.confirm/);
  assert.doesNotMatch(panelSource, /window\.alert/);
  // 页面里唯一的主色实底是"手动添加"表单的提交按钮（spec 0.3）。
  assert.doesNotMatch(panelSource, /btn-primary/);
  assert.equal([...formSource.matchAll(/btn-primary/g)].length, 1);
});

test('memory field captions are separate from editable values and metadata payloads', () => {
  const metadataCss = readFileSync(new URL('../components/Metadata.css', import.meta.url), 'utf8');
  assert.equal([...formSource.matchAll(/<span className="pi-memory-panel__field-label">\{label\}<\/span>/g)].length, 2);
  assert.match(formSource, /<input className="form-control pi-memory-panel__small-control" value=\{value\}/);
  assert.match(formSource, /<select className="form-control pi-memory-panel__small-control" value=\{value\}/);
  assert.match(metadataCss, /\.pi-memory-panel__field-label,/);
  assert.doesNotMatch(metadataCss, /\.pi-memory-panel__(?:small-field|small-control)[,{]/);
});
