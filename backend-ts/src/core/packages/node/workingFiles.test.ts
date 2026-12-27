import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openHands } from "./hands.ts";

let dir: string, repo: string;
const git = (...args: string[]) => {
  const got = Bun.spawnSync(["git", ...args], { cwd: repo, stderr: "pipe" });
  if (got.exitCode) throw new Error(got.stderr.toString());
  return got.stdout.toString().trim();
};
const inspect = (hands: Awaited<ReturnType<typeof openHands>>, block: string[] = []) =>
  hands.inspectTarget({ v: 1, probeId: "working", nodeId: "local", cwd: "~/repo", block, kind: "local", includeDirty: true }, () => undefined);
const open = () => openHands({ dir: join(dir, "hands"), home: dir, now: Date.now, rules: () => ({}), coders: () => [], isolate: async () => false });
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "xw-working-")));
  repo = join(dir, "repo");
  mkdirSync(repo);
  git("init", "-qb", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  writeFileSync(join(repo, "edit.txt"), "one\n");
  writeFileSync(join(repo, "remove.txt"), "old\n");
  git("add", ".");
  git("commit", "-qm", "A");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("同大小同时间的内容不同，暂存变化、删除、未跟踪都单独取证", async () => {
  const hands = await open(), file = join(repo, "edit.txt"), oddName = "-新\n文件.txt";
  const time = new Date(1700000000000);
  rmSync(join(repo, "remove.txt"));
  writeFileSync(join(repo, oddName), "额外的文件");
  writeFileSync(file, "two\n");
  utimesSync(file, time, time);
  const first = await inspect(hands);
  expect(first).toMatchObject({ ok: true, facts: { dirty: [
    { path: oddName, kind: "file", index: "?", worktree: "?" },
    { path: "edit.txt", kind: "file", index: ".", worktree: "M" },
    { path: "remove.txt", kind: "deleted", index: ".", worktree: "D" },
  ] } });
  writeFileSync(file, "six\n");
  utimesSync(file, time, time);
  const second = await inspect(hands);
  const edit = (got: Awaited<ReturnType<typeof inspect>>) => {
    if (!got.ok || got.kind !== "local") throw new Error("没有工作区快照");
    return got.facts.dirty?.find(one => one.path === "edit.txt");
  };
  expect(edit(first)?.digest).toMatch(/^[a-f0-9]{64}$/);
  expect(edit(second)?.digest).not.toBe(edit(first)?.digest);
  git("add", "edit.txt");
  const index = readFileSync(join(repo, ".git/index"));
  const staged = await inspect(hands);
  expect(edit(staged)).toMatchObject({ index: "M", worktree: ".", indexOid: git("rev-parse", ":edit.txt") });
  expect(edit(staged)?.digest).toBe(edit(second)?.digest);
  expect(readFileSync(join(repo, ".git/index"))).toEqual(index);
});

test("工作区快照只记链接本身，遇到明确禁读的改动返回整份失败", async () => {
  const hands = await open(), outside = join(dir, "elsewhere.txt");
  writeFileSync(outside, "不应该展开的材料");
  symlinkSync(outside, join(repo, "ref.txt"));
  expect(await inspect(hands)).toMatchObject({ ok: true, facts: { dirty: [{ path: "ref.txt", kind: "symlink", mode: "120000" }] } });
  expect(await inspect(hands, [outside])).toMatchObject({ ok: false, reason: "denied" });
});

test("仓库配置的外部过滤器不会因为只读取证而运行", async () => {
  const hands = await open();
  const marker = join(dir, "filter-called");
  writeFileSync(join(repo, ".gitattributes"), "*.txt filter=fixture\n");
  git("config", "filter.fixture.clean", `touch '${marker}'; cat`);
  writeFileSync(join(repo, "edit.txt"), "changed\n");
  expect(await inspect(hands)).toMatchObject({ ok: false, reason: "unsupported" });
  expect(await Bun.file(marker).exists()).toBe(false);
});
