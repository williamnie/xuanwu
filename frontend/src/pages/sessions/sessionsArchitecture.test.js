import { readSessionTranscriptSource, readSessionComposerSource } from '../../../test-support/sessionTestSources.js';
import assert from 'node:assert/strict';
import { readLocalizedSource as readFileSync } from '../../../test-support/localizedSource.js';
import test from 'node:test';

const pageSource = readFileSync(new URL('../Sessions.jsx', import.meta.url), 'utf8');
const sidebarSource = readFileSync(new URL('./SessionSidebar.jsx', import.meta.url), 'utf8');
const workspaceSource = readFileSync(new URL('./SessionWorkspace.jsx', import.meta.url), 'utf8');
const chatSource = readFileSync(new URL('./SessionChatWorkspace.jsx', import.meta.url), 'utf8');
const newSessionSource = readFileSync(new URL('./NewSessionWorkspace.jsx', import.meta.url), 'utf8');
const transcriptSource = readSessionTranscriptSource();
const infoSource = readFileSync(new URL('./SessionInfoPanel.jsx', import.meta.url), 'utf8');
const selectorsSource = readFileSync(new URL('./useSessionPageSelectors.js', import.meta.url), 'utf8');
const composerSource = readSessionComposerSource();

test('Sessions stays a focused orchestration container below 300 lines', () => {
  const lineCount = pageSource.split('\n').length;
  assert.ok(lineCount <= 300, `Sessions.jsx should stay at or below 300 lines, received ${lineCount}`);
  assert.match(pageSource, /import SessionSidebar from '.\/sessions\/SessionSidebar'/);
  assert.match(pageSource, /import SessionWorkspace from '.\/sessions\/SessionWorkspace'/);
  assert.match(pageSource, /useSessionsController\(/);
  const controllerSource = readFileSync(new URL('./useSessionsController.js', import.meta.url), 'utf8');
  assert.match(controllerSource, /useSessionPageSelectors\(/);
  assert.doesNotMatch(pageSource, /function SessionDetail\(/);
  assert.doesNotMatch(pageSource, /function SessionSidebarContent\(/);
});

test('list workspace transcript composer and info areas have explicit component owners', () => {
  assert.match(sidebarSource, /<VirtualSessionList/);
  assert.match(workspaceSource, /<SessionChatWorkspace/);
  assert.match(workspaceSource, /<NewSessionWorkspace/);
  assert.match(chatSource, /<SessionTranscript/);
  assert.match(chatSource, /<SessionComposer/);
  assert.match(chatSource, /observationNotice \? \(/);
  assert.match(chatSource, /className="client-chat-composer-section"/);
  assert.match(newSessionSource, /<PromptEditor/);
  assert.match(transcriptSource, /<SessionInfoPopover/);
  assert.match(infoSource, /Qoder Credits/);
  assert.match(infoSource, /不换算 USD\/CNY/);
  assert.match(infoSource, /累计语义未验证/);
  assert.match(infoSource, /className="session-info-panel"/);
});

test('local portal persistence selectors and reference search effects live below the page container', () => {
  assert.match(sidebarSource, /useState\(\(\) =>[\s\S]*PINNED_SESSIONS_STORAGE_KEY/);
  assert.match(sidebarSource, /document\.getElementById\(SESSION_APP_SIDEBAR_SLOT_ID\)/);
  assert.match(selectorsSource, /projectsApi\.searchProjectReferences/);
  assert.match(selectorsSource, /buildSessionComposerSuggestions/);
  assert.doesNotMatch(pageSource, /searchProjectReferences/);
  assert.doesNotMatch(pageSource, /codex-pinned-sessions/);
});

test('shared session composer copy remains provider neutral', () => {
  assert.match(composerSource, /给当前编程工具 session 发送消息/);
  assert.match(composerSource, /编程工具默认/);
  assert.doesNotMatch(composerSource, /当前 Codex session|Codex 默认|真实 Codex 模型列表/);
});
