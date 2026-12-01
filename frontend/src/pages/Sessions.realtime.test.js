import { readSessionPageSource, readSessionTranscriptSource } from '../../test-support/sessionTestSources.js';
import assert from 'node:assert/strict';
import { readLocalizedSource as readFileSync } from '../../test-support/localizedSource.js';
import test from 'node:test';

const sessionsSource = readSessionPageSource();
const transcriptSource = readSessionTranscriptSource();
const chatWorkspaceSource = readFileSync(new URL('./sessions/SessionChatWorkspace.jsx', import.meta.url), 'utf8');

test('session detail uses paginated summary turns without periodic full transcript replay', () => {
  assert.match(sessionsSource, /\(loadTranscriptPage \|\| runsApi\.getSessionTurns\)\(requestId/);
  assert.match(sessionsSource, /SESSION_TURN_PAGE_SIZE\s*=\s*20/);
  assert.doesNotMatch(sessionsSource, /SESSION_DETAIL_RECONCILE_INTERVAL_MS/);
  assert.doesNotMatch(sessionsSource, /setInterval\([^)]*loadSelected/);
});

test('embedded Run transcript does not load or poll the global session list', () => {
  assert.match(sessionsSource, /if \(showSidebar\) loadFirstPage\(\)/);
  assert.match(sessionsSource, /if \(!showSidebar\) return/);
  assert.match(sessionsSource, /if \(!showSidebar\) return undefined;[\s\S]*getSessionPreferences/);
  assert.doesNotMatch(sessionsSource, /SESSION_LIST_RECONCILE_INTERVAL_MS/);
});

test('live activity is consolidated in the execution summary without duplicate loading labels', () => {
  assert.match(transcriptSource, /<ToolsCollapsible tools=\{tools\} liveStatus=\{liveActivityStatus\(parsed\)\}/);
  assert.doesNotMatch(transcriptSource, /LiveActivityBanner|streaming-badge|thinking-placeholder|typing-dots/);
});

test('an in-flight send renders the optimistic user message before the existing working turn', () => {
  assert.match(chatWorkspaceSource, /<SessionTranscript[\s\S]*sending=\{sending\}/);
  assert.match(transcriptSource, /const working = Boolean\(running \|\| sending\);/);
  assert.match(transcriptSource, /shouldRenderLiveTurn\(liveEvents, working\)/);
  assert.match(
    transcriptSource,
    /localUserMessages\.map[\s\S]*<OptimisticUserMessageBubble[\s\S]*\{showLiveTurn && \([\s\S]*<LiveTurnItem/,
  );
});

test('issue execution start events immediately upsert and preserve a running session', () => {
  assert.match(
    sessionsSource,
    /setSessions\(\(prev\) => upsertRunningSessionFromEvent\(prev, event, projects\)\)/,
  );
  assert.match(sessionsSource, /preserveLoaded \? mergeRefreshedSessions\(current, data\) : data/);
});
