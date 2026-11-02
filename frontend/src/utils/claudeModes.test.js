import assert from 'node:assert/strict';
import test from 'node:test';
import { claudeModeChoices, claudeModeNotice, claudeModeUpdatePayload } from './claudeModes.js';

test('Claude mode choices separate the saved choice from the running one', () => {
  const pending = { claude_mode: 'herdr', claude_mode_active: 'sdk', claude_mode_restart_required: true };
  assert.deepEqual(claudeModeChoices(pending).map(c => [c.id, c.selected, c.running]), [
    ['sdk', false, true], ['herdr', true, false], ['cli-fallback', false, false],
  ]);
  assert.match(claudeModeNotice(pending), /herdr 原生终端.*重启/);
  assert.equal(claudeModeNotice({ claude_mode: 'herdr', claude_mode_active: 'herdr' }), '');
  assert.deepEqual(claudeModeChoices({}).find(c => c.selected).id, 'sdk');
});

test('only known Claude modes are sent to the runner settings API', () => {
  assert.deepEqual(claudeModeUpdatePayload('herdr'), { claude_mode: 'herdr' });
  assert.throws(() => claudeModeUpdatePayload('tmux'));
});
