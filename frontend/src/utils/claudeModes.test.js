import assert from 'node:assert/strict';
import test from 'node:test';
import { assertClaudeMode, claudeModeChoices } from './claudeModes.js';

test('Claude mode choices mark the running mode and default to SDK', () => {
  assert.deepEqual(claudeModeChoices('herdr').map(c => [c.id, c.active]), [['sdk', false], ['herdr', true], ['cli-fallback', false]]);
  assert.equal(claudeModeChoices(undefined).find(c => c.active).id, 'sdk');
  assert.equal(claudeModeChoices('remote').find(c => c.active).id, 'sdk');
});

test('only known Claude modes can be requested', () => {
  assert.equal(assertClaudeMode('herdr'), 'herdr');
  assert.throws(() => assertClaudeMode('tmux'));
});
