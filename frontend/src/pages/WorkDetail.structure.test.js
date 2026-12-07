import assert from 'node:assert/strict';
import { readLocalizedSource as readFileSync } from '../../test-support/localizedSource.js';
import test from 'node:test';

const detail = [
  './WorkDetail.jsx',
  './work/useWorkDetail.js',
  './work/WorkDetailStates.jsx',
  './work/workDetailFormatting.js',
].map(path => readFileSync(new URL(path, import.meta.url), 'utf8')).join('\n');
const board = [
  './WorkBoard.jsx',
  './work/WorkKanban.jsx',
  './work/WorkColumn.jsx',
  './work/WorkBoardHeader.jsx',
  './work/WorkEvidenceDialog.jsx',
  './work/useWorkKanbanData.js',
  './work/workKanbanModel.js',
].map(path => readFileSync(new URL(path, import.meta.url), 'utf8')).join('\n');
const model = readFileSync(new URL('./workDetailModel.js', import.meta.url), 'utf8');
const runList = readFileSync(new URL('./work/WorkRunList.jsx', import.meta.url), 'utf8');
const runsPage = readFileSync(new URL('./Runs.jsx', import.meta.url), 'utf8');
const runPanel = readFileSync(new URL('./work/WorkRunPanel.jsx', import.meta.url), 'utf8');
const reviewCard = readFileSync(new URL('./work/HumanReview.jsx', import.meta.url), 'utf8');
const reviewHook = readFileSync(new URL('./work/useHumanReview.jsx', import.meta.url), 'utf8');

// 2026-12-07 左右分栏：左栏 现在怎样 + 操作；右栏是唯一的 Tab 区，执行过程也是其中一个 Tab。
test('Work Detail keeps Now in the left column and every tab, runs included, on the right', () => {
  assert.match(detail, /t\('work\.sectionNow'\)/);
  assert.match(detail, /WORK_DETAIL_TABS\.map\(tab =>/);
  assert.match(detail, /role="tablist"/);
  assert.match(detail, /defaultWorkDetailTab\(workStatus, \{ selectedHandoffId, selectedRunId \}\)/);
  assert.match(detail, /<section className="work-detail-page work-detail-split animate-fade-in">\s*<div className="work-detail-main">/);
  const mainEnd = detail.indexOf('<section className="work-detail-panel work-detail-tabs-panel work-detail-side">');
  assert.ok(mainEnd > detail.indexOf("t('work.sectionNow')"), 'Now stays in the left column');
  assert.ok(detail.indexOf('id="work-detail-tab-runs"') > mainEnd, 'runs live in the right-side tab area');
  const nowIndex = detail.indexOf("t('work.sectionNow')");
  const tabsIndex = detail.indexOf('role="tablist"');
  assert.ok(nowIndex > 0 && nowIndex < tabsIndex);
  assert.ok(detail.indexOf('<HumanReviewCard') < tabsIndex, 'pending review must stay outside the tabs');
  assert.doesNotMatch(detail, /work-detail-view-tabs|activeView/);
  assert.match(detail, /workApi\.getWork\(workId\)/);
  assert.match(detail, /workApi\.getWorkTimeline/);
  assert.match(detail, /evidenceApi\.listEvidence/);
  assert.match(detail, /handoffsApi\.getHandoffs/);
  assert.match(detail, /<WorkDeliveryView/);
  assert.match(detail, /<WorkRunList/);
  assert.match(detail, /const shownRunId = selectedRunId \|\| latestRun\?\.id \|\| '';/);
  assert.match(detail, /selectedRunId=\{shownRunId\}/);
  assert.doesNotMatch(detail, /navigateTo\('handoffs'/);
  assert.match(detail, /activeTab === 'activity' && !activityLoaded/);
  assert.doesNotMatch(detail, /getWorkRelations|readiness|relationship|guardianAlerts|compatibility/);
  assert.doesNotMatch(detail, /<EvidencePanel/);
});

// 2026-12-07 Web 改版：执行记录不再单独成页，任务详情的执行 Tab 列出每次执行，并在下面内嵌选中那次的完整过程（取代 plan Q10）。
test('Task runs column switches runs with chips and shows the selected run in full', () => {
  assert.match(runList, /runsApi\.getRuns\(\{ page: 1, pageSize: RUN_PAGE_SIZE, workId \}\)/);
  assert.match(runList, /navigateTo\?\.\('tasks', workId, '', '', \{ runId: run\.id, replace: true \}\)/);
  assert.doesNotMatch(runList, /navigateTo\?\.\('runs'/);
  assert.match(runList, /RUN_REFRESH_EVENT_TYPES\.has/);
  assert.match(detail, /activeTab === 'runs' && shownRunId \? <WorkRunPanel key=\{shownRunId\}/);
  assert.match(runList, /className="work-run-chips" role="tablist"/);
  assert.match(runList, /aria-selected=\{current\}/);
  assert.match(runPanel, /<RunContextBar allowRetry=\{false\}[^>]*showWorkLink=\{false\}/);
  assert.match(runPanel, /<RunDetail navigateTo=\{navigateTo\} run=\{run\} \/>/);
  assert.match(runPanel, /runsApi\.getRun\(runId/);
  assert.match(runPanel, /RUN_REFRESH_EVENT_TYPES\.has/);
  assert.match(runsPage, /navigateTo\?\.\('tasks', redirectWorkId, '', '', \{ runId: activeRunId, replace: true \}\)/);
});

test('Task page lists and boards tasks and opens canonical Work Detail', () => {
  assert.match(board, /onViewChange/);
  assert.match(board, /WORK_BOARD_STATUSES\.map\(status =>/);
  assert.match(board, /navigateTo\('tasks', work\.id\)/);
  assert.doesNotMatch(board, /navigateTo\('issues', issueId\)/);
  assert.match(board, /work-card-identity/);
  assert.match(board, /`Issue #\$\{issueId\}`/);
  assert.doesNotMatch(board, /Issue #\$\{issueId\} authority/);
  assert.match(board, /<WorkDetail/);
  assert.match(board, /selectedHandoffId=\{selectedHandoffId\}/);
  assert.match(board, /selectedRunId=\{selectedRunId\}/);
  assert.doesNotMatch(board, /relations=|work-relation-row|indexRelationsByWork/);
});

test('Work Detail mutations use audited Work controls and the explicit human-review response', () => {
  assert.match(detail, /workApi\.controlWork\(work\.id, action, buildWorkActionPayload\(work, action\)\)/);
  assert.match(reviewHook, /workApi\.answerWorkHumanReview\(work\.id/);
  assert.match(detail, /useHumanReview\(/);
  assert.match(model, /expected_revision/);
  assert.doesNotMatch(detail, /window\.(alert|confirm)/);
});

test('Work Detail only exposes review for an explicit request and closes request-changes through the same Session', () => {
  assert.match(model, /decision\?\.owner === 'human'/);
  assert.match(detail, /<HumanReviewCard/);
  assert.match(reviewCard, /workHumanReviewActions\(request\.kind\)/);
  assert.match(detail, /decision\?\.phase === 'pi_deciding'/);
  assert.match(detail, /decision\?\.phase === 'pi_waiting'/);
  assert.match(detail, /decision\?\.phase === 'pi_error'/);
  assert.match(detail, /decision\?\.activity\?\.error/);
  assert.match(reviewCard, /submitChangesAndContinue/);
  assert.match(reviewCard, /reviewRevisionFlow/);
  assert.match(reviewHook, /review_request_id: request\?\.id/);
  assert.match(reviewHook, /review_revision: request\?\.revision/);
  assert.match(reviewHook, /request=\{pending\.request\}/);
  assert.match(reviewHook, /reviewError\.status === 409/);
  assert.match(detail, /<WorkFeedback feedback=\{detail\?\.feedback\}/);
});
