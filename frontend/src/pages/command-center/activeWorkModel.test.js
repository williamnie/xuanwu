import assert from 'node:assert/strict';
import { readLocalizedSource as readFileSync } from '../../../test-support/localizedSource.js';
import test from 'node:test';

test('home progress reads the aggregate summary and leaves run controls to the Runs page', () => {
  const apiSource = readFileSync(new URL('../../api/commandCenter.js', import.meta.url), 'utf8');
  const pageSource = readFileSync(new URL('./HomeProgress.jsx', import.meta.url), 'utf8');
  assert.match(apiSource, /\/api\/command-center\/summary/);
  assert.match(pageSource, /sections: \['active_work', 'recent_deliveries', 'system_health'\]/);
  assert.match(pageSource, /navigateTo\('runs', null, row\.runId\)/);
  assert.doesNotMatch(pageSource, /runsApi|workApi|controlRun|controlWork|updateIssue|cancelIssue|interruptSession/);
});
