import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';

const sourceDir = resolve(import.meta.dirname, '..', 'backend-ts', 'native', 'macos-notifier');
const rebuild = 'run backend-ts/scripts/build-macos-notifier.sh on a Mac and commit the result';

test('the committed macOS notifier matches its sources', () => {
  const lines = readFileSync(join(sourceDir, 'prebuilt', 'sources.sha256'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 4);
  for (const line of lines) {
    const [hash, path] = line.split(/\s+/);
    assert.equal(createHash('sha256').update(readFileSync(join(sourceDir, path))).digest('hex'), hash, `${path} changed: ${rebuild}`);
  }
});

test('the committed macOS notifier is a signed universal app without personal build data', () => {
  const contents = join(sourceDir, 'prebuilt', 'Xuanwu.app', 'Contents');
  const path = join(contents, 'MacOS', 'xuanwu-notifier');
  const binary = readFileSync(path);
  assert.ok(statSync(path).mode & 0o100, 'notifier must stay executable');
  assert.equal(binary.readUInt32BE(0), 0xcafebabe, 'expected a universal binary');
  const cpuTypes = Array.from({ length: binary.readUInt32BE(4) }, (_, index) => binary.readUInt32BE(8 + index * 20));
  assert.deepEqual(cpuTypes.sort(), [0x01000007, 0x0100000c]); // x86_64, arm64
  assert.ok(readFileSync(join(contents, '_CodeSignature', 'CodeResources')).length > 0);
  assert.doesNotMatch(binary.toString('latin1'), /\/Users\/|Apple Development/);
});
