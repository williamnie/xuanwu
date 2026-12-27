import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const root = new URL('..', import.meta.url).pathname;

test('fresh install, update check, upgrade, and release-owned rollback preserve authority state', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'xuanwu-upgrade-'));
  try {
    const home = join(temp, 'home');
    const fakeBin = join(temp, 'fake-bin');
    const install = join(temp, 'install');
    const state = join(temp, 'state');
    const calls = join(temp, 'calls.log');
    const releaseMissingQoder = await createRelease(temp, 'missing-qoder', 'v0.9.0', { includeQoder: false });
    const releaseV1 = await createRelease(temp, 'v1', 'v1.0.0');
    const releaseV2 = await createRelease(temp, 'v2', 'v1.1.0', { qoderCliVersion: '1.1.40' });
    // 模拟 v0.2.x：既不带 Skill 也不带来源插件。
    const releaseWithoutSkill = await createRelease(temp, 'without-skill', 'v0.8.0', {
      includeAgentSkill: false, includeSourcePlugins: false
    });
    const releaseWrongQoder = await createRelease(temp, 'wrong-qoder', 'v1.1.0', {
      qoderCliVersion: '1.1.40', bundledQoderCliVersion: '1.1.23'
    });
    const releaseInvalidQoder = await createRelease(temp, 'invalid-qoder', 'v1.1.0', { qoderCliVersion: null });
    await mkdir(join(home, 'Library', 'LaunchAgents'), { recursive: true });
    await mkdir(fakeBin, { recursive: true });
    await writeExecutable(join(fakeBin, 'uname'), '#!/bin/sh\ncase "$1" in -s) echo Darwin ;; -m) echo arm64 ;; *) echo Darwin ;; esac\n');
    await writeExecutable(join(fakeBin, 'curl'), '#!/bin/sh\nout=""; url=""; previous=""\nfor arg in "$@"; do if [ "$previous" = "-o" ]; then out="$arg"; fi; case "$arg" in http*) url="$arg" ;; esac; previous="$arg"; done\nif [ -n "$out" ]; then cp "$FIXTURE_RELEASE_DIR/${url##*/}" "$out"; fi\nexit 0\n');
    await writeExecutable(join(fakeBin, 'gh'), '#!/bin/sh\necho "gh $*" >> "$CALL_LOG"\n[ "$GH_ATTESTATION_FAIL" = "1" ] && exit 1\nexit 0\n');
    await writeExecutable(join(fakeBin, 'codex'), '#!/bin/sh\nexit 0\n');
    await writeExecutable(join(fakeBin, 'plutil'), '#!/bin/sh\nexit 0\n');
    await writeExecutable(join(fakeBin, 'launchctl'), '#!/bin/sh\necho "launchctl $*" >> "$CALL_LOG"\nexit 0\n');
    const env = {
      ...process.env,
      HOME: home,
      // 只改 HOME 不够：在 Codex 里跑测试时 CODEX_HOME 指向真实目录，安装器会把假 skill 写进去。
      ...isolatedSkillDirs(home),
      PATH: `${fakeBin}:${process.env.PATH}`,
      CALL_LOG: calls,
      XUANWU_INSTALL_DIR: install,
      XUANWU_STATE_DIR: state,
      XUANWU_ADDR: '127.0.0.1:3999',
      XUANWU_CLAUDE_AUTH_MODE: 'platform-profile',
      XUANWU_CLAUDE_PLATFORM_CONFIG_DIR: join(home, '.config', 'anthropic'),
      XUANWU_CLAUDE_PLATFORM_PROFILE: 'runner',
      XUANWU_VERIFY_ATTESTATION: 'require',
      FIXTURE_RELEASE_DIR: releaseV1,
    };

    const missingQoder = spawnSync('bash', [join(root, 'scripts', 'install-release.sh')], {
      env: { ...env, FIXTURE_RELEASE_DIR: releaseMissingQoder }, encoding: 'utf8'
    });
    assert.notEqual(missingQoder.status, 0);
    assert.match(missingQoder.stderr, /does not contain exact-pinned Qoder CLI executable/);

    const wrongQoder = spawnSync('bash', [join(root, 'scripts', 'install-release.sh')], {
      env: { ...env, FIXTURE_RELEASE_DIR: releaseWrongQoder }, encoding: 'utf8'
    });
    assert.notEqual(wrongQoder.status, 0);
    assert.match(wrongQoder.stderr, /Qoder CLI version 1\.1\.23 does not match required 1\.1\.40/);
    const invalidQoder = spawnSync('bash', [join(root, 'scripts', 'install-release.sh')], {
      env: { ...env, FIXTURE_RELEASE_DIR: releaseInvalidQoder }, encoding: 'utf8'
    });
    assert.notEqual(invalidQoder.status, 0);
    assert.match(invalidQoder.stderr, /invalid qoder_cli_version/);

    const legacyHome = join(temp, 'legacy-home');
    await mkdir(join(legacyHome, 'Library', 'LaunchAgents'), { recursive: true });
    const compatibleOldRelease = spawnSync('bash', [join(root, 'scripts', 'install-release.sh')], {
      env: {
        ...env,
        HOME: legacyHome,
        ...isolatedSkillDirs(legacyHome),
        XUANWU_INSTALL_DIR: join(temp, 'legacy-install'),
        XUANWU_STATE_DIR: join(temp, 'legacy-state'),
        FIXTURE_RELEASE_DIR: releaseWithoutSkill
      },
      encoding: 'utf8'
    });
    assert.equal(compatibleOldRelease.status, 0, `${compatibleOldRelease.stdout}\n${compatibleOldRelease.stderr}`);
    assert.match(compatibleOldRelease.stdout, /does not include the bundled Xuanwu agent Skill; continuing for compatibility/);
    assert.match(compatibleOldRelease.stdout, /does not include source plugins; continuing for compatibility/);
    await assert.rejects(stat(join(temp, 'legacy-install', 'xuanwu.source-plugins')));
    assert.match(compatibleOldRelease.stdout, /\[install\] RESULT status=ok version=v0\.8\.0 .* skill=none /);

    const fresh = spawnSync('bash', [join(root, 'scripts', 'install-release.sh')], { env, encoding: 'utf8' });
    assert.equal(fresh.status, 0, `${fresh.stdout}\n${fresh.stderr}`);
    assert.match(runVersion(join(install, 'xuanwu'), env), /v1\.0\.0/);
    assert.equal(await readFile(join(install, 'xuanwu.source-plugins', 'fixture-version'), 'utf8'), 'v1');
    assert.equal(await readFile(join(install, 'xuanwu.notifier', 'fixture-version'), 'utf8'), 'v1');
    assert.match(await readFile(join(install, 'xuanwu.qodercli', 'qodercli.mjs'), 'utf8'), /release-v1/);
    assert.match(runVersion(join(install, 'xuanwu.qodercli', 'qodercli.mjs'), env), /1\.1\.23/);
    assert.equal(await readFile(join(install, 'xuanwu.qodercli', 'policies', 'sandbox-default.toml'), 'utf8'), 'fixture-policy\n');
    assert.equal(
      await readFile(join(home, '.codex', 'skills', 'xuanwu', 'SKILL.md'), 'utf8'),
      '---\nname: xuanwu\ndescription: fixture v1.0.0\n---\n'
    );
    assert.match(fresh.stdout, /Installed Xuanwu skill for Codex/);
    const authTokenPath = join(state, 'auth_token');
    const authToken = (await readFile(authTokenPath, 'utf8')).trim();
    assert.match(authToken, /^(?:[A-Za-z0-9+/]{43}=|[a-f0-9]{64})$/);
    assert.equal((await stat(authTokenPath)).mode & 0o777, 0o600);
    assert.match(fresh.stdout, /remote access token generated; value hidden because output is not an interactive terminal/);
    assert.match(fresh.stdout, /remote access token file:/);
    assert.doesNotMatch(fresh.stdout, new RegExp(authToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    const result = fresh.stdout.match(/^\[install\] RESULT (.*)$/m);
    assert.ok(result, fresh.stdout);
    assert.match(result[1], /^status=ok version=v1\.0\.0 url=http:\/\/127\.0\.0\.1:3999\/ /);
    assert.match(result[1], new RegExp(`skill=${escapeRegExp(join(home, '.codex', 'skills', 'xuanwu'))} `));
    assert.match(fresh.stdout, /next: sign in by running '.*open --addr http:\/\/127\.0\.0\.1:3999'/);
    const unsignedAuto = spawnSync('bash', [join(root, 'scripts', 'install-release.sh')], {
      env: { ...env, XUANWU_VERIFY_ATTESTATION: 'auto', XUANWU_AGENT_SKILL_TARGET: 'all', GH_ATTESTATION_FAIL: '1' }, encoding: 'utf8'
    });
    assert.equal(unsignedAuto.status, 0, `${unsignedAuto.stdout}\n${unsignedAuto.stderr}`);
    assert.match(unsignedAuto.stdout, /SHA-256 verified but signed GitHub provenance is unavailable/);
    assert.equal(
      await readFile(join(home, '.claude', 'skills', 'xuanwu', 'SKILL.md'), 'utf8'),
      '---\nname: xuanwu\ndescription: fixture v1.0.0\n---\n'
    );
    const corePlist = await readFile(join(home, 'Library', 'LaunchAgents', 'com.xiaobei.xuanwu.core.plist'), 'utf8');
    assert.match(corePlist, new RegExp(`<key>XUANWU_INSTALL_DIR</key>\\s*<string>${escapeRegExp(install)}</string>`));
    assert.match(corePlist, /<key>XUANWU_CLAUDE_AUTH_MODE<\/key>\s*<string>platform-profile<\/string>/);
    assert.match(corePlist, /<key>XUANWU_CLAUDE_PLATFORM_PROFILE<\/key>\s*<string>runner<\/string>/);
    await writeFile(join(state, 'runner.db'), 'authority-survives-release-changes');

    const updateEnv = { ...env, FIXTURE_RELEASE_DIR: releaseV2 };
    const updater = join(install, 'xuanwu-update');
    const check = spawnSync('bash', [updater, 'check', '--json'], { env: updateEnv, encoding: 'utf8' });
    assert.equal(check.status, 0, check.stderr);
    assert.deepEqual(JSON.parse(check.stdout), { current: 'v1.0.0', latest: 'v1.1.0', update_available: true });

    const denied = spawnSync('bash', [updater, 'upgrade', '--actor', 'release-test', '--actor-kind', 'llm'], {
      env: updateEnv, encoding: 'utf8'
    });
    assert.notEqual(denied.status, 0);
    assert.match(denied.stderr, /mutation requires --apply/);

    const archiveV2 = join(releaseV2, 'xuanwu_darwin_arm64.tar.gz');
    const validArchiveV2 = await readFile(archiveV2);
    await writeFile(archiveV2, Buffer.concat([validArchiveV2, Buffer.from('tampered')]));
    const rejectedInstall = spawnSync('bash', [join(install, 'xuanwu-install')], {
      env: { ...updateEnv, XUANWU_VERSION: 'v1.1.0' }, encoding: 'utf8'
    });
    assert.notEqual(rejectedInstall.status, 0);
    assert.match(rejectedInstall.stderr, /SHA-256 mismatch/);
    assert.match(runVersion(join(install, 'xuanwu'), updateEnv), /v1\.0\.0/);
    await writeFile(archiveV2, validArchiveV2);

    const commonGate = [
      '--apply', '--actor', 'release-test', '--actor-kind', 'system',
      '--audit-ref', 'test:release-rehearsal', '--reason', 'isolated rehearsal',
      '--backup-ref', 'fixture:verified-backup'
    ];
    const upgrade = spawnSync('bash', [updater, 'upgrade', ...commonGate, '--confirm-backup-tested'], {
      env: updateEnv, encoding: 'utf8'
    });
    assert.equal(upgrade.status, 0, `${upgrade.stdout}\n${upgrade.stderr}`);
    assert.match(runVersion(join(install, 'xuanwu'), updateEnv), /v1\.1\.0/);
    assert.equal(await readFile(join(install, 'xuanwu.source-plugins', 'fixture-version'), 'utf8'), 'v2');
    assert.equal(await readFile(join(install, 'xuanwu.notifier', 'fixture-version'), 'utf8'), 'v2');
    assert.match(await readFile(join(install, 'xuanwu.qodercli', 'qodercli.mjs'), 'utf8'), /release-v2/);
    assert.match(runVersion(join(install, 'xuanwu.qodercli', 'qodercli.mjs'), env), /1\.1\.40/);
    assert.equal(await readFile(join(state, 'runner.db'), 'utf8'), 'authority-survives-release-changes');
    assert.equal((await readFile(authTokenPath, 'utf8')).trim(), authToken);

    const rollback = spawnSync('bash', [updater, 'rollback', ...commonGate, '--snapshot', 'latest', '--confirm-data-compatible'], {
      env: updateEnv, encoding: 'utf8'
    });
    assert.equal(rollback.status, 0, `${rollback.stdout}\n${rollback.stderr}`);
    assert.match(runVersion(join(install, 'xuanwu'), updateEnv), /v1\.0\.0/);
    assert.match(runVersion(join(install, 'xuanwu.qodercli', 'qodercli.mjs'), env), /1\.1\.23/);
    assert.equal(await readFile(join(install, 'xuanwu.source-plugins', 'fixture-version'), 'utf8'), 'v1');
    assert.equal(await readFile(join(install, 'xuanwu.notifier', 'fixture-version'), 'utf8'), 'v1');
    assert.match(await readFile(join(install, 'xuanwu.qodercli', 'qodercli.mjs'), 'utf8'), /release-v1/);
    assert.equal(await readFile(join(state, 'runner.db'), 'utf8'), 'authority-survives-release-changes');
    assert.equal((await readFile(authTokenPath, 'utf8')).trim(), authToken);

    const audit = await readFile(join(state, 'logs', 'release-upgrade.log'), 'utf8');
    assert.match(audit, /action=upgrade outcome=applied from=v1\.0\.0 to=v1\.1\.0/);
    assert.match(audit, /action=rollback outcome=applied from=v1\.1\.0 to=v1\.0\.0/);
    const callLog = await readFile(calls, 'utf8');
    assert.match(callLog, /gh attestation verify .* --repo williamnie\/xuanwu --signer-workflow williamnie\/xuanwu\/\.github\/workflows\/release\.yml/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('fresh Linux install finishes without node or user linger', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'xuanwu-nonode-'));
  try {
    const home = join(temp, 'home');
    const fakeBin = join(temp, 'fake-bin');
    const toolBin = join(temp, 'tool-bin');
    const install = join(temp, 'install');
    const state = join(temp, 'state');
    const release = await createRelease(temp, 'linux', 'v1.0.0', {
      asset: 'xuanwu_linux_amd64.tar.gz', qoderNeedsNode: true
    });
    await mkdir(home, { recursive: true });
    await mkdir(fakeBin, { recursive: true });
    // 只放安装器需要的系统命令，确保 PATH 上没有 node（node 常和 bash 同在 /usr/bin，不能只删目录）。
    await mkdir(toolBin, { recursive: true });
    for (const tool of ['bash', 'sh', 'env', 'tar', 'gzip', 'awk', 'sed', 'grep', 'tr', 'cat', 'cp', 'mv', 'rm',
      'mkdir', 'mktemp', 'chmod', 'install', 'date', 'dirname', 'basename', 'head', 'od', 'openssl',
      'sha256sum', 'shasum', 'sleep', 'ln']) {
      const found = spawnSync('bash', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
      if (found) spawnSync('ln', ['-s', found, join(toolBin, tool)]);
    }
    await writeExecutable(join(fakeBin, 'uname'), '#!/bin/sh\ncase "$1" in -s) echo Linux ;; -m) echo x86_64 ;; *) echo Linux ;; esac\n');
    await writeExecutable(join(fakeBin, 'curl'), '#!/bin/sh\nout=""; url=""; previous=""\nfor arg in "$@"; do if [ "$previous" = "-o" ]; then out="$arg"; fi; case "$arg" in http*) url="$arg" ;; esac; previous="$arg"; done\nif [ -n "$out" ]; then cp "$FIXTURE_RELEASE_DIR/${url##*/}" "$out"; fi\nexit 0\n');
    await writeExecutable(join(fakeBin, 'systemctl'), '#!/bin/sh\nexit 0\n');
    await writeExecutable(join(fakeBin, 'loginctl'), '#!/bin/sh\ncase "$1" in show-user) echo no ;; *) exit 1 ;; esac\n');
    const env = {
      HOME: home,
      USER: 'tester',
      ...isolatedSkillDirs(home),
      PATH: `${fakeBin}:${toolBin}`,
      XUANWU_ADDR: '127.0.0.1:3008',
      XUANWU_INSTALL_DIR: install,
      XUANWU_STATE_DIR: state,
      XUANWU_AUTH_TOKEN_FILE: join(home, '.local', 'state', 'xuanwu', 'auth_token'),
      XUANWU_VERIFY_ATTESTATION: 'skip',
      FIXTURE_RELEASE_DIR: release,
    };
    for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
    assert.equal(spawnSync('bash', ['-c', 'command -v node'], { env }).status, 1, 'node must not be on PATH');
    const fresh = spawnSync(join(toolBin, 'bash'), [join(root, 'scripts', 'install-release.sh')], { env, encoding: 'utf8' });
    assert.equal(fresh.status, 0, `${fresh.stdout}\n${fresh.stderr}`);
    assert.match(fresh.stdout, /node not found; skipped Qoder CLI version check/);
    assert.match(fresh.stderr, /sudo loginctl enable-linger tester/);
    assert.match(fresh.stdout, /RESULT status=ok version=v1\.0\.0 url=http:\/\/127\.0\.0\.1:3008\/ .* path_ok=no linger=no /);
    assert.match(fresh.stdout, new RegExp(`next: sign in by running '${escapeRegExp(join(install, 'xuanwu'))} open'`));
    assert.match(await readFile(join(home, '.config', 'systemd', 'user', 'xuanwu-core.service'), 'utf8'), /serve --role core/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('optional tools: only the chosen ones are installed, in the user folder, without secrets, and a failure does not stop Xuanwu', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'xuanwu-tools-'));
  try {
    const home = join(temp, 'home');
    const fakeBin = join(temp, 'fake-bin');
    const calls = join(temp, 'calls.log');
    const release = await createRelease(temp, 'tools', 'v1.0.0');
    await mkdir(join(home, 'Library', 'LaunchAgents'), { recursive: true });
    await mkdir(fakeBin, { recursive: true });
    await writeExecutable(join(fakeBin, 'uname'), '#!/bin/sh\ncase "$1" in -s) echo Darwin ;; -m) echo arm64 ;; *) echo Darwin ;; esac\n');
    // dws 脚本正常安装并记下它拿到的环境；herdr 脚本下载到的不是脚本。
    await writeExecutable(join(fakeBin, 'curl'), `#!/bin/sh
out=""; url=""; previous=""
for arg in "$@"; do if [ "$previous" = "-o" ]; then out="$arg"; fi; case "$arg" in http*) url="$arg" ;; esac; previous="$arg"; done
case "$url" in
  *dingtalk-workspace-cli*) printf '#!/bin/sh\\nenv > "$HOME/dws.env"\\ncat > "$HOME/dws.stdin"\\nmkdir -p "$HOME/.local/bin"\\nprintf "#!/bin/sh\\\\n" > "$HOME/.local/bin/dws"\\nchmod +x "$HOME/.local/bin/dws"\\n' > "$out" ;;
  *herdr.dev*) printf '<html>' > "$out" ;;
  *) [ -z "$out" ] || cp "$FIXTURE_RELEASE_DIR/\${url##*/}" "$out" ;;
esac
`);
    for (const name of ['gh', 'codex', 'plutil', 'launchctl']) await writeExecutable(join(fakeBin, name), '#!/bin/sh\nexit 0\n');
    await writeExecutable(join(fakeBin, 'npm'), `#!/bin/sh\necho "npm $*" >> '${calls}'\nexit 0\n`);
    // 测试机上可能真装了这些工具，PATH 里只留系统目录。
    const env = {
      HOME: home, ...isolatedSkillDirs(home), PATH: `${fakeBin}:/usr/bin:/bin`, TMPDIR: temp, USER: 'tester',
      XUANWU_INSTALL_DIR: join(temp, 'install'), XUANWU_STATE_DIR: join(temp, 'state'), XUANWU_ADDR: '127.0.0.1:3999',
      XUANWU_AUTH_TOKEN: 'fixture-secret-token', ANTHROPIC_API_KEY: 'fixture-api-key', FIXTURE_RELEASE_DIR: release
    };
    const run = tools => spawnSync('bash', [join(root, 'scripts', 'install-release.sh')], {
      env: { ...env, ...(tools === undefined ? {} : { XUANWU_INSTALL_TOOLS: tools }) }, encoding: 'utf8', input: 'rest of the piped installer\n'
    });

    const unknown = run('dws,curl');
    assert.notEqual(unknown.status, 0);
    assert.match(unknown.stderr, /XUANWU_INSTALL_TOOLS must be/);

    const none = run(undefined);
    assert.equal(none.status, 0, `${none.stdout}\n${none.stderr}`);
    assert.match(none.stdout, / tools=dws:missing,lark-cli:missing,herdr:missing /);
    await assert.rejects(stat(join(home, '.local', 'bin', 'dws')));

    const all = run('all');
    assert.equal(all.status, 0, `${all.stdout}\n${all.stderr}`);
    assert.match(all.stdout, /RESULT status=ok .* tools=dws:ok,lark-cli:failed,herdr:failed /);
    const toolEnv = await readFile(join(home, 'dws.env'), 'utf8');
    assert.match(toolEnv, /^DWS_NO_SKILLS=1$/m);
    assert.doesNotMatch(toolEnv, /fixture-secret-token|fixture-api-key/);
    assert.equal(await readFile(join(home, 'dws.stdin'), 'utf8'), '');
    assert.match(await readFile(calls, 'utf8'), new RegExp(`^npm install -g --prefix ${escapeRegExp(join(home, '.local'))} .*@larksuite/cli@latest$`, 'm'));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('the installer takes tools from the same places as the one-click install in the app', async () => {
  const installer = await readFile(join(root, 'scripts', 'install-release.sh'), 'utf8');
  const manifest = async id => JSON.parse(await readFile(join(root, 'backend-ts', 'plugins', id, 'manifest.json'), 'utf8')).requires[0].install;
  const dws = await manifest('dingtalk');
  assert.ok(installer.includes(`${dws.script} ${Object.entries(dws.env).map(([key, value]) => `${key}=${value}`).join(' ')} ;;`));
  assert.ok(installer.includes(`${(await manifest('feishu-user')).npm}@latest`));
  const herdr = (await readFile(join(root, 'backend-ts', 'src', 'providers', 'claude', 'herdrInstall.ts'), 'utf8')).match(/HERDR_INSTALL_SCRIPT = "([^"]+)"/)[1];
  assert.ok(installer.includes(`install_tool_script ${herdr} ;;`));
});

test('release manifest enforces tag format, changelog, and target metadata', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'xuanwu-manifest-'));
  try {
    const output = join(temp, 'release.json');
    const result = spawnSync('node', [join(root, 'scripts', 'write-release-manifest.mjs'),
      '--version', 'v0.1.0', '--revision', 'abc123', '--build-stamp', 'stamp-test',
      '--output', output, '--target', 'bun-darwin-arm64', '--require-changelog'
    ], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const manifest = JSON.parse(await readFile(output, 'utf8'));
    assert.equal(manifest.version, 'v0.1.0');
    assert.equal(manifest.source_of_truth, 'runner.db');
    const backendPackage = JSON.parse(await readFile(join(root, 'backend-ts/package.json'), 'utf8'));
    assert.equal(manifest.qoder_cli_version, backendPackage.dependencies['@qoder-ai/qodercli']);
    assert.deepEqual(manifest.targets, [{
      asset: 'xuanwu_darwin_arm64.tar.gz',
      target: 'bun-darwin-arm64'
    }]);
    const core = spawnSync('node', [join(root, 'scripts', 'write-release-manifest.mjs'), '--core',
      '--version', 'v0.1.0', '--revision', 'abc123', '--build-stamp', 'stamp-test',
      '--output', output, '--target', 'bun-darwin-arm64', '--require-changelog'
    ], { encoding: 'utf8' });
    assert.equal(core.status, 0, core.stderr);
    const packaged = JSON.parse(await readFile(output, 'utf8'));
    // 名字不能和老玄武的包一样：v0.4.5 的安装脚本认不出新包，会照老办法装坏。
    assert.deepEqual(packaged.targets, [{ asset: 'xuanwu-core_darwin_arm64.tar.gz', target: 'bun-darwin-arm64' }]);
    assert.equal(packaged.source_of_truth, 'xuanwu.db');
    assert.doesNotMatch(packaged.rollback, /runner\.db/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('independent updater performs backup rehearsal before applying a queued release', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'xuanwu-ui-upgrade-'));
  try {
    const home = join(temp, 'home');
    const fakeBin = join(temp, 'fake-bin');
    const install = join(temp, 'install');
    const state = join(temp, 'state');
    const releaseV1 = await createRelease(temp, 'queued-v1', 'v1.0.0');
    const releaseV2 = await createRelease(temp, 'queued-v2', 'v1.1.0');
    await mkdir(join(home, 'Library', 'LaunchAgents'), { recursive: true });
    await mkdir(fakeBin, { recursive: true });
    await writeExecutable(join(fakeBin, 'uname'), '#!/bin/sh\ncase "$1" in -s) echo Darwin ;; -m) echo arm64 ;; *) echo Darwin ;; esac\n');
    await writeExecutable(join(fakeBin, 'curl'), '#!/bin/sh\nout=""; url=""; previous=""\nfor arg in "$@"; do if [ "$previous" = "-o" ]; then out="$arg"; fi; case "$arg" in http*) url="$arg" ;; esac; previous="$arg"; done\nif [ -n "$out" ]; then cp "$FIXTURE_RELEASE_DIR/${url##*/}" "$out"; fi\n');
    await writeExecutable(join(fakeBin, 'gh'), '#!/bin/sh\nexit 0\n');
    await writeExecutable(join(fakeBin, 'codex'), '#!/bin/sh\nexit 0\n');
    await writeExecutable(join(fakeBin, 'plutil'), '#!/bin/sh\nexit 0\n');
    await writeExecutable(join(fakeBin, 'launchctl'), '#!/bin/sh\nexit 0\n');
    const env = {
      ...process.env,
      HOME: home,
      // 只改 HOME 不够：在 Codex 里跑测试时 CODEX_HOME 指向真实目录，安装器会把假 skill 写进去。
      ...isolatedSkillDirs(home),
      PATH: `${fakeBin}:${process.env.PATH}`,
      XUANWU_ADDR: '127.0.0.1:3999',
      XUANWU_INSTALL_DIR: install,
      XUANWU_STATE_DIR: state,
      XUANWU_VERIFY_ATTESTATION: 'skip',
      FIXTURE_RELEASE_DIR: releaseV1,
    };
    const fresh = spawnSync('bash', [join(root, 'scripts', 'install-release.sh')], { env, encoding: 'utf8' });
    assert.equal(fresh.status, 0, `${fresh.stdout}\n${fresh.stderr}`);
    await writeFile(join(state, 'runner.db'), 'authority-survives-queued-upgrade');

    const jobs = join(state, 'release-update-jobs');
    const job = join(jobs, 'job-queued');
    await mkdir(job, { recursive: true });
    await Promise.all([
      writeFile(join(job, 'from_version'), 'v1.0.0\n'),
      writeFile(join(job, 'target_version'), 'v1.1.0\n'),
      writeFile(join(job, 'state'), 'pending\n'),
      writeFile(join(job, 'created_at'), '2026-09-01T00:00:00Z\n'),
      writeFile(join(jobs, 'pending'), 'job-queued\n'),
      writeFile(join(jobs, 'latest'), 'job-queued\n'),
    ]);
    const updater = join(install, 'xuanwu-update');
    const result = spawnSync('bash', [updater, 'apply-pending'], {
      env: { ...env, FIXTURE_RELEASE_DIR: releaseV2 }, encoding: 'utf8'
    });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}\n${await readFile(join(job, 'worker.log'), 'utf8').catch(() => '')}`);
    assert.equal((await readFile(join(job, 'state'), 'utf8')).trim(), 'succeeded');
    assert.match((await readFile(join(job, 'backup_ref'), 'utf8')).trim(), /state-backups\/xuanwu-backup-/);
    assert.match(runVersion(join(install, 'xuanwu'), env), /v1\.1\.0/);
    assert.equal(await readFile(join(state, 'runner.db'), 'utf8'), 'authority-survives-queued-upgrade');

    const rollback = spawnSync('bash', [updater, 'rollback',
      '--snapshot', 'latest', '--apply', '--actor', 'release-test', '--actor-kind', 'user',
      '--audit-ref', 'test:queued-rollback', '--reason', 'queued upgrade rollback rehearsal',
      '--backup-ref', (await readFile(join(job, 'backup_ref'), 'utf8')).trim(), '--confirm-data-compatible'
    ], { env: { ...env, FIXTURE_RELEASE_DIR: releaseV2 }, encoding: 'utf8' });
    assert.equal(rollback.status, 0, `${rollback.stdout}\n${rollback.stderr}`);
    assert.equal((await readFile(join(job, 'state'), 'utf8')).trim(), 'rolled_back');
    assert.equal((await readFile(join(job, 'rolled_back_to'), 'utf8')).trim(), 'v1.0.0');
    assert.match(runVersion(join(install, 'xuanwu'), env), /v1\.0\.0/);
    assert.equal(await readFile(join(state, 'runner.db'), 'utf8'), 'authority-survives-queued-upgrade');
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('release package keeps Bun runtime assets beside the executable and smokes the host binary', async () => {
  const [script, workflow, runbook] = await Promise.all([
    readFile(join(root, 'scripts', 'package-release.sh'), 'utf8'),
    readFile(join(root, '.github', 'workflows', 'release.yml'), 'utf8'),
    readFile(join(root, 'docs', 'runbooks', 'release-upgrade-rollback.md'), 'utf8'),
  ]);
  assert.match(script, /bun test --timeout 60000/);
  assert.match(workflow, /run: bun test --timeout 60000/);
  assert.match(workflow, /run: npm --prefix frontend ci/);
  assert.doesNotMatch(workflow, /npm --prefix frontend install/);
  assert.match(workflow, /bun-version: '1\.3\.14'/);
  assert.match(workflow, /bun install --cwd backend-ts --frozen-lockfile/);
  assert.match(workflow, /if: github\.event\.repository\.private == false/);
  assert.match(script, /release checkout has tracked changes after dependency installation/);
  assert.match(runbook, /\(cd dist\/release && shasum -a 256 -c checksums\.txt\)/);
  assert.match(script, /cp "\$source\/package\.json" "\$pkg_dir\/package\.json"/);
  assert.match(script, /"\$pkg_dir\/theme"/);
  assert.match(script, /"\$pkg_dir\/assets"/);
  assert.match(script, /"\$pkg_dir\/export-html"/);
  assert.match(script, /run_step "packaged host binary smoke" "\$binary" --version/);
  assert.match(script, /stage_claude_sdk_executable "\$target" "\$pkg_dir"/);
  assert.match(script, /"\$pkg_dir\/xuanwu\.claude-agent-sdk"/);
  assert.match(script, /stage_qodercli_runtime "\$pkg_dir"/);
  assert.match(script, /"\$pkg_dir\/xuanwu\.qodercli"/);
  assert.match(script, /policies\/sandbox-default\.toml/);
  assert.match(script, /stage_pi_policy_extension "\$pkg_dir"/);
  assert.match(script, /"\$pkg_dir\/xuanwu\.pi-policy-extension\.ts"/);
  assert.match(script, /"\$ROOT_DIR\/skills\/xuanwu" "\$pkg_dir\/skills\/xuanwu"/);
  assert.match(script, /"\$ROOT_DIR\/scripts\/install-agent-skill\.sh" "\$pkg_dir\/scripts\/install-agent-skill\.sh"/);
  assert.match(script, /"\$ROOT_DIR\/README\.zh-CN\.md" "\$pkg_dir\/README\.zh-CN\.md"/);
  assert.match(script, /"\$ROOT_DIR\/LICENSE" "\$pkg_dir\/LICENSE"/);
  assert.match(script, /"\$ROOT_DIR\/NOTICE" "\$pkg_dir\/NOTICE"/);
  assert.doesNotMatch(script, /COMMERCIAL-LICENSE\.md/);
  assert.doesNotMatch(script, /"\$pkg_dir\/pi-coding-agent\/package\.json"/);
});

test('release rollback snapshots split and compatibility service registrations', async () => {
  const [installer, updater] = await Promise.all([
    readFile(join(root, 'scripts', 'install-release.sh'), 'utf8'),
    readFile(join(root, 'scripts', 'update-release.sh'), 'utf8'),
  ]);
  assert.doesNotMatch(installer, /rm -f "\$legacy_plist"/);
  assert.match(installer, /disable --now "\$SERVICE_NAME\.service"/);
  assert.match(updater, /\$LABEL\.web\.plist/);
  assert.match(updater, /\$LABEL\.core\.plist/);
  assert.match(updater, /\$LABEL\.updater\.plist/);
  assert.match(updater, /\$SERVICE_NAME-web\.service/);
  assert.match(updater, /\$SERVICE_NAME-core\.service/);
  assert.match(updater, /\$SERVICE_NAME-updater\.service/);
  assert.match(installer, /Xuanwu Release Updater/);
  assert.match(installer, /ExecStart=\$UPDATER_PATH apply-pending/);
  assert.match(updater, /snapshot\/bin\/xuanwu\.claude-agent-sdk/);
  assert.match(updater, /restore_file "\$snapshot\/bin\/xuanwu\.claude-agent-sdk" "\$CLAUDE_SDK_EXECUTABLE_PATH"/);
  assert.match(updater, /snapshot\/bin\/xuanwu\.qodercli/);
  assert.match(updater, /restore_dir "\$snapshot\/bin\/xuanwu\.qodercli" "\$QODERCLI_RUNTIME_PATH"/);
  assert.match(updater, /snapshot\/bin\/xuanwu\.pi-policy-extension\.ts/);
  assert.match(updater, /restore_file "\$snapshot\/bin\/xuanwu\.pi-policy-extension\.ts" "\$PI_POLICY_EXTENSION_PATH" 0644/);
  assert.match(updater, /restore_service_registration "\$snapshot"/);
});

async function createRelease(temp, name, version, options = {}) {
  const release = join(temp, `release-${name}`);
  const fixture = join(temp, `fixture-${name}`);
  await mkdir(release, { recursive: true });
  await mkdir(join(fixture, 'web'), { recursive: true });
  await writeExecutable(join(fixture, 'xuanwu'), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "xuanwu ${version} build=test bun=test"; exit 0; fi
if [ "$1" = "backup" ]; then
  action="$2"; shift 2; output=""; target=""
  while [ "$#" -gt 0 ]; do
    case "$1" in --output) shift; output="$1" ;; --target-state-dir) shift; target="$1" ;; esac
    shift
  done
  if [ "$action" = "export" ]; then mkdir -p "$output"; printf '{}\n' > "$output/manifest.json"; fi
  if [ "$action" = "import" ]; then mkdir -p "$target"; fi
  printf '{"verified":true}\n'
  exit 0
fi
exit 0
`);
  await writeExecutable(join(fixture, 'xuanwu.claude-agent-sdk'), '#!/bin/sh\nexit 0\n');
  if (options.includeQoder !== false) {
    await mkdir(join(fixture, 'xuanwu.qodercli', 'policies'), { recursive: true });
    const qoderCliVersion = options.bundledQoderCliVersion ?? options.qoderCliVersion ?? '1.1.23';
    // qoderNeedsNode 时和真实包一样靠 node 运行，用来验证没装 node 也能装完。
    const shebang = options.qoderNeedsNode ? '#!/usr/bin/env node' : '#!/bin/sh';
    const body = options.qoderNeedsNode ? `// release-${name}\nconsole.log('${qoderCliVersion}');\n` : `# release-${name}\necho ${qoderCliVersion}\n`;
    await writeExecutable(join(fixture, 'xuanwu.qodercli', 'qodercli.mjs'), `${shebang}\n${body}`);
    await writeFile(join(fixture, 'xuanwu.qodercli', 'policies', 'sandbox-default.toml'), 'fixture-policy\n');
  }
  if (options.includeSourcePlugins !== false) {
    await mkdir(join(fixture, 'xuanwu.source-plugins'), { recursive: true });
    await writeFile(join(fixture, 'xuanwu.source-plugins', 'fixture-version'), name);
  }
  await mkdir(join(fixture, 'xuanwu.notifier'), { recursive: true });
  await writeFile(join(fixture, 'xuanwu.notifier', 'fixture-version'), name);
  await writeFile(join(fixture, 'xuanwu.pi-policy-extension.ts'), `// release-${name}\nexport default function extension() {}\n`);
  if (options.includeAgentSkill !== false) {
    await mkdir(join(fixture, 'skills', 'xuanwu'), { recursive: true });
    await mkdir(join(fixture, 'scripts'), { recursive: true });
    await writeFile(join(fixture, 'skills', 'xuanwu', 'SKILL.md'), `---\nname: xuanwu\ndescription: fixture ${version}\n---\n`);
    await writeFile(join(fixture, 'scripts', 'install-agent-skill.sh'), await readFile(join(root, 'scripts', 'install-agent-skill.sh')));
  }
  await writeFile(join(fixture, 'web', 'index.html'), version);
  for (const script of ['daemon.sh', 'install-release.sh', 'update-release.sh']) {
    await writeFile(join(fixture, script), await readFile(join(root, 'scripts', script)));
    await chmod(join(fixture, script), 0o755);
  }
  const assetName = options.asset ?? 'xuanwu_darwin_arm64.tar.gz';
  const archive = join(release, assetName);
  assert.equal(spawnSync('tar', ['-czf', archive, '-C', fixture, '.']).status, 0);
  const metadata = join(release, 'release.json');
  await writeFile(metadata, `${JSON.stringify({
    version,
    ...('qoderCliVersion' in options ? { qoder_cli_version: options.qoderCliVersion } : {})
  }, null, 2)}\n`);
  await writeFile(join(release, 'checksums.txt'), [
    `${await sha256(archive)}  ${assetName}`,
    `${await sha256(metadata)}  release.json`,
    ''
  ].join('\n'));
  return release;
}

function runVersion(binary, env) {
  const result = spawnSync(binary, ['--version'], { env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function sha256(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

async function writeExecutable(path, content) {
  await writeFile(path, content);
  await chmod(path, 0o755);
}

function isolatedSkillDirs(home) {
  return {
    CODEX_HOME: join(home, '.codex'),
    XUANWU_CODEX_SKILLS_DIR: undefined,
    XUANWU_CLAUDE_SKILLS_DIR: undefined,
    XUANWU_AGENTS_SKILLS_DIR: undefined
  };
}

test('release builds the new hub and node and checks the unpacked host archive', async () => {
  const script = await readFile(join(root, 'scripts/package-release.sh'), 'utf8');
  assert.match(script, /bun build \.\/src\/core\/main\.ts/);
  assert.doesNotMatch(script, /bun build \.\/src\/main\.ts|cp -R .*frontend\/dist/);
  assert.match(script, /smoke-core-release\.mjs" "\$OUT_DIR\/\$asset\.tar\.gz"/);
});
