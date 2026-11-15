import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const relocatedFiles = [
  ['backend-ts/src/db/repositories/workLedger.ts', 'backend-ts/test-support/workLedger.ts'],
  ['backend-ts/src/db/repositories/workLedgerMapping.ts', 'backend-ts/test-support/workLedgerMapping.ts'],
  ['backend-ts/src/integrations/tracker/fakeIssueAdapter.ts', 'backend-ts/test-support/fakeIssueAdapter.ts'],
  ['backend-ts/src/nodes/testing.ts', 'backend-ts/test-support/nodes/testing.ts'],
  ['backend-ts/src/http/fixtures/eventStreamServer.ts', 'backend-ts/test-support/eventStreamServer.ts'],
  ['frontend/src/pages/sessions/sessionTestSources.js', 'frontend/test-support/sessionTestSources.js'],
];

test('obsolete preview deployment wrapper is absent', () => {
  assert.equal(existsSync(new URL('deploy-bun-preview.sh', root)), false);
});

for (const [previous, current] of relocatedFiles) {
  test(`${current} lives outside production sources`, () => {
    assert.equal(existsSync(new URL(previous, root)), false, previous);
    assert.equal(existsSync(new URL(current, root)), true, current);
  });
}
