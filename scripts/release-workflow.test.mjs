import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

const root = new URL('..', import.meta.url).pathname;

test('CI, package, and Release all invoke the canonical repository hygiene authority', async () => {
  const [ci, release, packaging] = await Promise.all([
    readFile(join(root, '.github', 'workflows', 'ci.yml'), 'utf8'),
    readFile(join(root, '.github', 'workflows', 'release.yml'), 'utf8'),
    readFile(join(root, 'scripts', 'package-release.sh'), 'utf8'),
  ]);
  const command = 'node scripts/repository-hygiene-audit.mjs';
  assert.ok(ci.includes(command));
  assert.ok(release.includes(command));
  assert.ok(packaging.includes('node "$ROOT_DIR/scripts/repository-hygiene-audit.mjs"'));
});

test('manual CI is read-only, frozen, and runs every required gate', async () => {
  const workflow = await readFile(join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
  const triggers = workflow.match(/^on:\n([\s\S]*?)(?=^\S)/m)?.[1];
  assert.equal(triggers?.trim(), 'workflow_dispatch:');
  assert.match(workflow, /permissions:\n\s+contents: read/);
  assert.doesNotMatch(workflow, /contents: write|packages: write|id-token: write|gh release/);
  assert.match(workflow, /bun install --cwd backend-ts --frozen-lockfile --ignore-scripts/);
  assert.match(workflow, /npm --prefix frontend ci --ignore-scripts/);
  for (const gate of [
    'node scripts/check-core-types.mjs',
    'bun test --timeout 60000',
    'node --test scripts/*.test.mjs',
    'npm --prefix frontend run lint',
    'npm --prefix frontend run build',
    'node scripts/repository-hygiene-audit.mjs',
    'node scripts/dependency-security-audit.mjs',
    'git diff --check'
  ]) assert.ok(workflow.includes(gate), `CI is missing ${gate}`);
});

test('Release tests one pinned revision in parallel with packaging and gates publication', async () => {
  const workflow = await readFile(join(root, '.github', 'workflows', 'release.yml'), 'utf8');
  const [beforePublish, publish] = workflow.split('\n  release:\n');
  assert.doesNotMatch(beforePublish, /contents: write|gh release|actions\/attest/);
  assert.equal(beforePublish.match(/ref: \$\{\{ needs.resolve.outputs.revision \}\}/g)?.length, 2);
  assert.equal(beforePublish.match(/run: bun test /g)?.length, 1);
  assert.ok(beforePublish.includes('--shard=${{ matrix.shard }}/${{ strategy.job-total }}'));
  assert.ok(beforePublish.includes('shard: [1, 2, 3, 4]'));
  assert.match(beforePublish, /build:\n    needs: resolve[\s\S]*XUANWU_DEFER_BACKEND_TESTS: '1'\n +run: \.\/scripts\/package-release\.sh/);
  assert.match(publish, /needs: \[resolve, test, build\]/);
  assert.doesNotMatch(publish, /always\(\)|continue-on-error/);
  assert.match(publish, /actions\/download-artifact[\s\S]*sha256sum --check[\s\S]*actions\/attest[\s\S]*gh release create/);
});

test('在 Mac 上用系统工具处理归档，解包冒烟直接使用发给节点的地址', async () => {
  const workflow = await readFile(join(root, '.github/workflows/release.yml'), 'utf8');
  const pack = await readFile(join(root, 'scripts/package-release.sh'), 'utf8');
  const smoke = await readFile(join(root, 'scripts/smoke-core-release.mjs'), 'utf8');
  assert.match(workflow, /build:\n    needs: resolve\n    runs-on: macos-/);
  assert.match(pack, /sign_macos_binary "\$outfile"/);
  assert.match(pack, /tar -czf[\s\S]*archive_matches/);
  assert.match(smoke, /worker\.env\.XUANWU_PAIR = uri;/);
});
