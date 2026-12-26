import assert from 'node:assert/strict';
import { readLocalizedSource as readFileSync } from '../../test-support/localizedSource.js';
import test from 'node:test';

test('old hub planning policy keeps plain-language unattended decomposition rules', () => {
  const instructions = readFileSync(new URL('../../../backend-ts/src/pi/issues/issue-planning.md', import.meta.url), 'utf8');
  assert.match(instructions, /must \*\*说人话\*\*/);
  assert.match(instructions, /match the language of the user's current request/);
  assert.match(instructions, /write Issue titles, `一句话目标`.*in Simplified Chinese/);
  assert.match(instructions, /Every Issue must have one `一句话目标`/);
  assert.match(instructions, /Do not target a fixed Issue count/);
  assert.match(instructions, /Determine the count dynamically/);
  assert.match(instructions, /Ask at most one question for the entire batch/);
  assert.match(instructions, /Only enqueue `夜间可执行` Issues/);
  assert.match(instructions, /Create `需要人工` Issues as `triage` and do not enqueue them/);
  assert.match(instructions, /selected Agent Profile resolves to `approval=unattended`/);
  assert.match(instructions, /report `needs_user` truthfully/);
  assert.match(instructions, /Never label it `failed` or `done` merely to release the workspace lock/);
  assert.match(instructions, /essential context exists only in the planning conversation/);
  assert.match(instructions, /exact `Issue #<id>` references/);
  assert.match(instructions, /待人工验收 N 项，完成前不算整体验收通过/);
  assert.match(instructions, /Do not make the user read every Issue body/);
});
