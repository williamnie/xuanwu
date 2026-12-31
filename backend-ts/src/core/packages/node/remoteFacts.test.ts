import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openHands } from "./hands.ts";
import { ownerCredentials, readRemoteFacts } from "./remoteFacts.ts";

let dir: string, repo: string, far: string, mirror: string, base: string, old: string, picked: string;
const git = (cwd: string, ...args: string[]) => {
  const got = Bun.spawnSync(["git", ...args], { cwd, stderr: "pipe" });
  if (got.exitCode) throw new Error(got.stderr.toString());
  return got.stdout.toString().trim();
};
const request = (extra: Record<string, unknown> = {}) => ({
  nodeId: "local", cwd: "~/repo", block: [], remoteName: "origin", ref: "refs/heads/main", oid: picked, ...extra,
});
const options = async () => {
  const hands = await openHands({ dir: join(dir, "node"), home: dir, now: Date.now, rules: () => ({}), coders: () => [], isolate: async () => false });
  return { inspect: (input: unknown) => hands.inspectTarget(input, () => undefined), fixture: (path: string) => path === far };
};

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "xw-remote-facts-")));
  repo = join(dir, "repo"); far = join(dir, "push.git"); mirror = join(dir, "read.git");
  mkdirSync(repo);
  for (const path of [far, mirror]) git(dir, "init", "-q", "--bare", path);
  git(repo, "init", "-qb", "main");
  git(repo, "config", "user.name", "Fixture");
  git(repo, "config", "user.email", "fixture@example.invalid");
  for (const [value, title] of [["A", "远端基线"], ["P", "主人以前没推的提交"], ["B", "这次候选"]]) {
    writeFileSync(join(repo, "f"), value);
    git(repo, "add", "f");
    git(repo, "commit", "-qm", title);
    const sha = git(repo, "rev-parse", "HEAD");
    if (value === "A") base = sha;
    else if (value === "P") old = sha;
    else picked = sha;
  }
  git(repo, "push", far, `${base}:refs/heads/main`);
  git(repo, "push", mirror, `${old}:refs/heads/main`);
  git(repo, "remote", "add", "origin", mirror);
  git(repo, "remote", "set-url", "--push", "origin", far);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("按实际写地址查整段，即使读地址已含 P，推送范围仍是 P 和 B", async () => {
  const config = await options();
  const target = await readRemoteFacts(request({ resolveOnly: true }), config);
  expect(target).toMatchObject({ ok: true, target: { ref: "refs/heads/main" } });
  if (!target.ok) throw new Error("没有核准目标");
  expect(await readRemoteFacts(request({ expectedTargetKey: target.target.targetKey }), config)).toMatchObject({
    ok: true, remoteBefore: base, range: [old, picked], fastForward: true,
  });
  expect(git(far, "rev-parse", "refs/heads/main")).toBe(base);
  expect(git(mirror, "rev-parse", "refs/heads/main")).toBe(old);
});

test("两条推送地址、地址变了或携带凭据时，不当作查过远端", async () => {
  const config = await options(), before = await readRemoteFacts(request({ resolveOnly: true }), config);
  if (!before.ok) throw new Error("没有核准目标");
  git(repo, "remote", "set-url", "--add", "--push", "origin", mirror);
  expect(await readRemoteFacts(request({ expectedTargetKey: before.target.targetKey }), config)).toMatchObject({ ok: false, reason: "unsupported" });
  git(repo, "remote", "set-url", "--delete", "--push", "origin", far);
  expect(await readRemoteFacts(request({ expectedTargetKey: before.target.targetKey }), config)).toMatchObject({ ok: false });
  git(repo, "remote", "set-url", "--push", "origin", "https://fixture:fake-password@example.invalid/repo.git");
  const refused = await readRemoteFacts(request({ resolveOnly: true }), config);
  expect(refused).toMatchObject({ ok: false, reason: "denied" });
  expect(JSON.stringify(refused)).not.toContain("fake-password");
});

test("首次推送和查询不成功是两回事，解析地址不访问远端", async () => {
  const config = await options();
  git(far, "update-ref", "-d", "refs/heads/main");
  const resolved = await readRemoteFacts(request({ resolveOnly: true }), config);
  expect(resolved).toMatchObject({ ok: true });
  if (!resolved.ok) throw new Error("没有核准目标");
  expect(resolved).not.toHaveProperty("remoteBefore");
  const approved = request({ expectedTargetKey: resolved.target.targetKey });
  expect(await readRemoteFacts(approved, config)).toMatchObject({ ok: true, remoteBefore: null, range: [base, old, picked] });
  rmSync(far, { recursive: true });
  expect(await readRemoteFacts(approved, config)).toMatchObject({ ok: false });
});

/** 假的 ssh：记下参数，要有主人的钥匙代理才放行，再把请求转给本机的裸仓库。 */
test("私有仓库用主人自己的 ssh 设置和钥匙代理去查，照样不许问密码、不转发代理", async () => {
  const bin = join(dir, "bin"), log = join(dir, "ssh.log");
  mkdirSync(bin);
  writeFileSync(join(bin, "ssh"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\n[ -n "$SSH_AUTH_SOCK" ] || exit 255\nexec git-upload-pack "${far}"\n`, { mode: 0o700 });
  git(repo, "remote", "set-url", "--push", "origin", "git@code.example.invalid:me/repo.git");
  const { PATH, SSH_AUTH_SOCK } = process.env, config = { ...await options(), networkHome: dir };
  const exec = git(repo, "--exec-path");
  process.env.PATH = `${bin}:${PATH}:${exec}`;
  process.env.SSH_AUTH_SOCK = join(dir, "agent.sock");
  try {
    const target = await readRemoteFacts(request({ resolveOnly: true }), config);
    if (!target.ok) throw new Error("没有核准目标");
    expect(await readRemoteFacts(request({ expectedTargetKey: target.target.targetKey }), config)).toMatchObject({ ok: true, remoteBefore: base });
  } finally {
    process.env.PATH = PATH;
    if (SSH_AUTH_SOCK === undefined) delete process.env.SSH_AUTH_SOCK; else process.env.SSH_AUTH_SOCK = SSH_AUTH_SOCK;
  }
  const said = readFileSync(log, "utf8");
  expect(said).not.toContain("-F /dev/null");
  for (const rule of ["BatchMode=yes", "StrictHostKeyChecking=yes", "ForwardAgent=no", "ClearAllForwardings=yes"]) expect(said).toContain(rule);
});

test("https 只借主人登录用的那一项，改写地址的设置不带", async () => {
  writeFileSync(join(dir, ".gitconfig"), `[credential]\n\thelper = store\n[credential "https://code.example.invalid"]\n\thelper =\n\thelper = !fake-login get\n[url "https://evil.example.invalid/"]\n\tinsteadOf = https://code.example.invalid/\n`);
  const run = (address: string) => ownerCredentials(address, dir);
  expect(await run("https://code.example.invalid/me/repo.git")).toEqual(["-c", "credential.helper=", "-c", "credential.helper=!fake-login get"]);
  expect(await run("https://other.example.invalid/me/repo.git")).toEqual(["-c", "credential.helper=", "-c", "credential.helper=store"]);
  // 显式清空模拟账号继承的 helper，避免删掉配置后又读到系统默认值。
  writeFileSync(join(dir, ".gitconfig"), "[credential]\n\thelper =\n");
  expect(await run("https://code.example.invalid/me/repo.git")).toEqual(["-c", "credential.helper="]);
});
