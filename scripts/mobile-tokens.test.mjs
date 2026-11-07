import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CSS_PATH, DART_PATH, parseColor, render } from './mobile-tokens.mjs';

test('generated mobile tokens match docs/design/mobile-app/tokens.json', () => {
  const { css, dart } = render();
  assert.equal(readFileSync(CSS_PATH, 'utf8'), css, 'run node scripts/mobile-tokens.mjs');
  assert.equal(readFileSync(DART_PATH, 'utf8'), dart, 'run node scripts/mobile-tokens.mjs');
});

test('color parser keeps alpha for soft tints', () => {
  assert.deepEqual(parseColor('#D4F25A'), { r: 212, g: 242, b: 90, a: 1 });
  assert.deepEqual(parseColor('rgba(212, 242, 90, 0.16)'), { r: 212, g: 242, b: 90, a: 0.16 });
  assert.throws(() => parseColor('red'));
});
