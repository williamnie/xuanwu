import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const root = new URL('..', import.meta.url).pathname;

test('Codex 装上的 xuanwu 技能是完整的：说明、拆分办法、脚本，脚本能跑', async () => {
  const target = await mkdtemp(join(tmpdir(), 'xuanwu-skill-'));
  try {
    const result = spawnSync('bash', [join(root, 'scripts/install-xuanwu-skill.sh')], {
      env: { ...process.env, XUANWU_CODEX_SKILLS_DIR: target }, encoding: 'utf8'
    });
    assert.equal(result.status, 0, result.stderr);
    for (const file of ['SKILL.md', 'references/planning.md', 'scripts/issue.mjs']) {
      assert.equal(await readFile(join(target, 'xuanwu', file), 'utf8'),
        await readFile(join(root, 'skills/xuanwu', file), 'utf8'));
    }
    const help = spawnSync('node', [join(target, 'xuanwu/scripts/issue.mjs'), '--help'], { encoding: 'utf8' });
    assert.equal(help.status, 0);
    assert.match(help.stderr, /create plan\.json/);
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});
