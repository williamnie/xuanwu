import test from 'node:test';
import assert from 'node:assert/strict';
import { readLocalizedSource as readFileSync } from '../../test-support/localizedSource.js';

const pageSource = [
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
const apiSource = readFileSync(new URL('../api/projects.js', import.meta.url), 'utf8');

test('Projects treats PI takeover as the default project contract without an opt-out', () => {
  assert.match(editorSource, /projectsApi\.createProject\(\{ id: pathCheck\.suggested_id, \.\.\.payload \}\)/);
  assert.match(editorSource, /创建并接管/);
  assert.doesNotMatch(pageSource, /ProjectMetaRow|PI 无人值守接管/);
  assert.doesNotMatch(pageSource, /formPiManaged|handleTogglePiManaged|isTakeoverEnabled/);
  assert.doesNotMatch(pageSource, /bindProjectToPi|unbindProjectFromPi/);
  assert.doesNotMatch(pageSource, /暂停监听|开启监听/);
  assert.doesNotMatch(pageSource, /handleStartLoop|handleStopLoop/);
  assert.doesNotMatch(pageSource, /formAutoRun|handleToggleAutoRun/);
  assert.doesNotMatch(pageSource, /auto_manage|auto_triage|auto_enqueue|default_mode|supervisor_mode/);
});

test('Projects client does not expose takeover or loop toggles', () => {
  assert.doesNotMatch(apiSource, /bindProjectToPi|unbindProjectFromPi/);
  assert.doesNotMatch(apiSource, /startProjectLoop|stopProjectLoop/);
});

test('project editor explains provider policy without claiming a shared OS sandbox', () => {
  assert.match(editorSource, /执行权限与确认/);
  assert.match(editorSource, /隔离能力/);
  assert.match(editorSource, /低权限仍会启动/);
  assert.doesNotMatch(editorSource, /127\.0\.0\.1 \/ localhost/);
});
