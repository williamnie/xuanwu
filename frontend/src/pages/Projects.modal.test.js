import { readStylesheet } from '../../test-support/readStylesheet.js';
import assert from 'node:assert/strict';
import { readLocalizedSource as readFileSync } from '../../test-support/localizedSource.js';
import test from 'node:test';

const source = [
  './Projects.jsx',
  './projects/ProjectCard.jsx',
  './projects/useProjectsActions.js',
].map(path => readFileSync(new URL(path, import.meta.url), 'utf8')).join('\n');
const editorSource = [
  './ProjectSettingsEditor.jsx',
  './projects/useProjectSettingsEditor.js',
  './projects/ProjectRuntimeFields.jsx',
  './projects/projectSettingsForm.js',
].map(path => readFileSync(new URL(path, import.meta.url), 'utf8')).join('\n');
const presetsSource = readFileSync(new URL('./ExecutionPresetsPanel.jsx', import.meta.url), 'utf8');
const managerSource = readFileSync(new URL('./AgentProfileManager.jsx', import.meta.url), 'utf8');
const css = readStylesheet(new URL('./Projects.css', import.meta.url));

function ruleFor(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  assert.ok(match, `missing CSS rule for ${selector}`);
  return match[1];
}

test('project config modal keeps its header and footer fixed while its body scrolls', () => {
  assert.match(source, /className={`modal-content project-config-modal project-config-modal-\${modalMode}`}/);
  assert.match(source, /className="project-config-modal-header"/);
  assert.match(editorSource, /'project-config-modal-form'/);
  assert.match(editorSource, /'project-config-modal-body'/);
  assert.match(editorSource, /'project-config-modal-footer'/);

  const modalRule = ruleFor('.project-config-modal');
  assert.match(modalRule, /max-height:\s*calc\(100vh - 48px\)/);
  assert.match(modalRule, /overflow:\s*hidden/);

  const formRule = ruleFor('.project-config-modal-form');
  assert.match(formRule, /flex:\s*1 1 auto/);
  assert.match(formRule, /min-height:\s*0/);

  const bodyRule = ruleFor('.project-config-modal-body');
  assert.match(bodyRule, /flex:\s*1 1 auto/);
  assert.match(bodyRule, /overflow-y:\s*auto/);
  assert.match(bodyRule, /overscroll-behavior:\s*contain/);

  const footerRule = ruleFor('.project-config-modal-footer');
  assert.match(footerRule, /flex:\s*0 0 auto/);
  assert.match(footerRule, /justify-content:\s*flex-end/);
});

test('project modal is viewport-centered and uses a custom compact disclosure', () => {
  assert.match(source, /className="glass-card settings-project-panel"/);
  assert.doesNotMatch(source, /settings-project-panel animate-fade-in/);
  assert.match(source, /import ModalOverlay from '\.\.\/components\/ModalOverlay\.jsx'/);
  assert.equal(source.match(/<ModalOverlay className="project-modal-overlay">/g)?.length, 2);
  assert.match(css, /\.project-config-modal-create\s*\{[\s\S]*?max-width:\s*640px/);
  assert.match(css, /\.project-modal-overlay\s*\{[\s\S]*?padding:\s*var\(--space-6\)/);
  assert.match(ruleFor('.project-modal-overlay'), /backdrop-filter:\s*none/);
  assert.match(editorSource, /<details className="project-settings-advanced">/);
  assert.match(readFileSync(new URL('./ProjectSettingsEditor.css', import.meta.url), 'utf8'), /summary:focus-visible[\s\S]*?box-shadow:\s*inset 3px 0 0 var\(--primary\)/);
});

test('project deletion uses an in-app confirmation instead of a browser dialog', () => {
  assert.doesNotMatch(source, /window\.(?:alert|confirm)\s*\(/);
  assert.match(source, /onClick=\{\(\) => handleOpenDeleteModal\(proj\)\}/);
  assert.match(source, /className="modal-content project-delete-modal"/);
  assert.match(source, /role="alertdialog"/);
  assert.match(source, /将同时删除 \{deleteProjectIssueCount\} 个关联 Issue/);
  assert.match(source, /projectsApi\.deleteProject\(projectToDelete\.id\)/);

  const modalRule = ruleFor('.project-delete-modal');
  assert.match(modalRule, /max-width:\s*480px/);
  assert.match(modalRule, /overflow:\s*hidden/);
  assert.match(css, /\.project-delete-confirm-button\s*\{[\s\S]*?background:\s*var\(--error\)/);
});

test('project cards keep operational information and edit locally inside Settings', () => {
  assert.match(source, /className="glass-card project-card"/);
  assert.match(source, /className="project-status-pill"/);
  assert.doesNotMatch(source, /project-card-stats|count-todo|count-done|count-failed/);
  assert.match(source, /href=\{appHashForRoute\(\{ currentPage: 'tasks', filterProject: proj\.id, taskScope: 'all' \}\)\}/);
  assert.match(source, /t\('projects\.viewTasks'\)/);
  assert.match(source, /const activeCount = counts\.in_progress/);
  assert.match(source, /deleteProjectIssueCount/);
  assert.match(source, /aria-label={`编辑 \${proj\.name} 配置`}/);
  assert.match(source, /handleOpenEditModal\(proj\)/);
  assert.match(source, /mode=\{modalMode\}/);
  assert.doesNotMatch(source, /<details className="project-card-details">/);
  assert.doesNotMatch(source, /ProjectMetaRow/);
  assert.doesNotMatch(source, />Capabilities</);
  assert.doesNotMatch(source, />运行模式</);
  assert.doesNotMatch(css, /\.project-card-details/);
  assert.doesNotMatch(css, /\.project-card-meta/);

  const cardRule = ruleFor('.project-card');
  assert.match(cardRule, /gap:\s*var\(--space-2-5\)/);
  assert.match(cardRule, /padding:\s*var\(--space-3\)/);

  const footerRule = ruleFor('.project-card-footer');
  assert.match(footerRule, /display:\s*flex/);
  assert.match(footerRule, /justify-content:\s*space-between/);
});

test('project card actions share one compact control height', () => {
  const actionsRule = ruleFor('.project-card-actions');
  assert.match(actionsRule, /--project-card-control-height:\s*var\(--button-height\)/);
  assert.match(actionsRule, /align-items:\s*center/);

  const buttonRule = ruleFor('.project-card-actions .btn');
  assert.match(buttonRule, /height:\s*var\(--project-card-control-height\)/);
  assert.match(buttonRule, /min-height:\s*var\(--project-card-control-height\)/);

  const iconButtonRule = ruleFor('.project-card-actions .project-card-icon-btn');
  assert.match(iconButtonRule, /min-width:\s*var\(--project-card-control-height\)/);
  assert.match(css, /\.project-card-delete-btn:hover:not\(:disabled\)\s*\{/);
});

test('project config modal reads Provider catalog and models from generic APIs', () => {
  assert.match(editorSource, /systemApi\.getProviders\(\)/);
  // 远程项目读取节点上的模型列表，本机项目 nodeId 为空。
  assert.match(editorSource, /systemApi\.getProviderModels\(provider, \{ nodeId \}\)/);
  assert.match(editorSource, /providerOptionsFromCatalog\(ui\.providerCatalog\)/);
  assert.match(editorSource, /buildProviderModelOptions\(ui\.formProvider, ui\.codexModels, \[ui\.formModel\]\)/);
  assert.match(editorSource, /modelOptions\.map\(option =>/);
  assert.match(editorSource, /模型列表读取失败，已保留当前值/);
  assert.match(editorSource, /<select aria-label="默认模型"/);
  assert.doesNotMatch(editorSource, /<input[^>]*formModel/);
  assert.match(editorSource, /executionPolicyPresets\(ui\.providerCatalog, ui\.formProvider/);
  assert.match(editorSource, /isolationLabel\(ui\.providerCatalog, ui\.formProvider\)/);
  assert.match(editorSource, /低权限仍会启动；越权操作会被拒绝/);
  assert.match(editorSource, /resolveProviderExecutionPolicy/);
  assert.match(editorSource, /静态建议，已保留当前自定义值/);
  assert.doesNotMatch(editorSource, /FALLBACK_CODEX_MODEL_OPTIONS/);
  assert.doesNotMatch(editorSource, /CODEX_MODEL_OPTIONS\.some\(option => option\.value === model\)/);
});

test('project config modal shows provider loading and failure states instead of a blank engine field', () => {
  assert.match(editorSource, /providerCatalogLoading: true/);
  assert.match(editorSource, /aria-busy=\{ui\.providerCatalogLoading\}/);
  assert.match(editorSource, /正在读取可用编程工具…/);
  assert.match(editorSource, /正在读取已启用且可用的 Code Agent…/);
  assert.match(editorSource, /读取编程工具失败：\$\{ui\.providerCatalogError\}/);
  assert.match(editorSource, /!providerReady && !historicalProviderPreserved/);
  assert.match(editorSource, /codeAgentLabel\(ui\.formProvider, ui\.providerCatalog\).*（不可用）/);
  assert.match(presetsSource, /<AgentProfileSelectOptions/);

  const editorCss = readFileSync(new URL('./ProjectSettingsEditor.css', import.meta.url), 'utf8');
  assert.match(editorCss, /\.project-settings-loading-hint::before\s*\{[\s\S]*?animation:\s*xuanwu-spin/);
  assert.match(editorCss, /@media \(prefers-reduced-motion: reduce\)/);
});

test('new project form defaults to one required field and keeps optional controls collapsed', () => {
  assert.match(editorSource, /<label><span className="ds-mono-label">项目路径 \*<\/span><\/label>/);
  assert.match(editorSource, /mode === 'create'[\s\S]*<details className="project-settings-advanced">/);
  assert.match(editorSource, /高级运行配置（可选）/);
  assert.match(editorSource, /mode === 'edit'[\s\S]*loadAgentProfiles\(\)/);
  assert.doesNotMatch(editorSource, /<AgentProfileManager/);
  assert.match(editorSource, /<AgentProfileSelectOptions catalog=\{presetCatalog\.catalog\}/);
  assert.match(editorSource, /href="#\/settings\?section=advanced:presets"/);
  assert.match(editorSource, /在 高级 → 执行预设 中修改/);
  assert.match(editorSource, /更多选项/);
  assert.match(managerSource, /<details className="project-profile-overrides">[\s\S]*?更多选项[\s\S]*?推理深度[\s\S]*?执行速度/);
  assert.match(managerSource, /Skill 意图/);
  assert.doesNotMatch(managerSource, /Plugin 意图|onFieldChange\('plugin_intents'/);
});

test('new project form checks the selected location and uses its collision-free project ID', () => {
  assert.match(editorSource, /mode === 'create'\s*\? await projectsApi\.checkPath\(payload\.cwd, \{ nodeId: ui\.formNodeId \}\)\s*: null/);
  assert.match(editorSource, /if \(pathCheck && !pathCheck\.directory\) throw new Error/);
  assert.match(editorSource, /projectsApi\.createProject\(\{ id: pathCheck\.suggested_id, \.\.\.payload \}\)/);
  assert.doesNotMatch(editorSource, /projectIdFromPath/);
});
