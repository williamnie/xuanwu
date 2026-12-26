import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('新玄武类型检查拦住自己的错和配置错误，放过老代码的错', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'xuanwu-types-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const backend = join(cwd, 'backend-ts');
  mkdirSync(join(backend, 'src/core/packages'), { recursive: true });
  const config = join(backend, 'tsconfig.json');
  const core = join(backend, 'src/core/packages/example.test.ts');
  const check = () => spawnSync(process.execPath, [join(import.meta.dirname, 'check-core-types.mjs')], { cwd, encoding: 'utf8' });

  writeFileSync(config, '{"compilerOptions":{"strict":true,"types":[]}}');
  writeFileSync(join(backend, 'src/old.ts'), 'export const old: number = "wrong";');
  writeFileSync(core, 'export const value: string = 42;');
  const broken = check();
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /src\/core\/packages\/example.test.ts.*TS2322/);
  assert.doesNotMatch(broken.stderr, /src\/old.ts/);

  writeFileSync(core, 'export const value: string = "ok";');
  const fixed = check();
  assert.equal(fixed.status, 0, fixed.stderr);

  writeFileSync(config, '{"compilerOptions":{"invalidOption":true}}');
  assert.equal(check().status, 1);
});
