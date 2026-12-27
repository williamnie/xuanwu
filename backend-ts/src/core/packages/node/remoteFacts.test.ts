import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openHands } from "./hands.ts";
import { readRemoteFacts } from "./remoteFacts.ts";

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
