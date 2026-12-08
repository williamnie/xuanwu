import assert from 'node:assert/strict';
import { readLocalizedSource as readFileSync } from '../../../test-support/localizedSource.js';
import test from 'node:test';

test('home shows recent deliveries as one line of links into the delivery detail', () => {
  const page = readFileSync(new URL('./HomeProgress.jsx', import.meta.url), 'utf8');
  assert.match(page, /navigateTo\(item\.route\.page, item\.route\.workId \|\| item\.workId, '', item\.route\.handoffId\)/);
  assert.doesNotMatch(page, /handoffsApi|createHandoff|updateHandoff/);
});
