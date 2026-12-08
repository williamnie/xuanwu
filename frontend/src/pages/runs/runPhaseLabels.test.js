import assert from 'node:assert/strict';
import { readLocalizedSource as readFileSync } from '../../../test-support/localizedSource.js';
import test from 'node:test';
import { RUN_PHASE_META, runPhaseLabel } from './runPhaseLabels.js';

test('labels cover every phase the progress projector can return', () => {
  const source = readFileSync(new URL('../../../../backend-ts/src/events/runProgressProjector.ts', import.meta.url), 'utf8');
  const union = source.match(/export type RunProgressPhase =([\s\S]*?);/)[1];
  for (const [, phase] of union.matchAll(/"([a-z_]+)"/g)) {
    assert.ok(RUN_PHASE_META[phase], phase);
    assert.equal(runPhaseLabel(phase), RUN_PHASE_META[phase].label);
  }
  assert.equal(runPhaseLabel('future_phase'), '状态未知');
  assert.equal(runPhaseLabel(null), '状态未知');
});
