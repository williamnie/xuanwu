import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FileDoor } from "../files.ts";
import type { InspectReason } from "./deliveryWire.ts";
import { openHands } from "./hands.ts";
import { gitAt, InspectionError } from "./inspectTarget.ts";
import { workingFiles } from "./workingFiles.ts";

/** 以前整份清单最多只收这么多字节，再大就核对不了。 */
const OLD_LIMIT = 266240;
const ROW = "100644 ".length + 40 + " 0\t".length + "\0".length;
let dir: string, repo: string;
const raw = (args: string[], input?: string) => {
  const got = Bun.spawnSync(["git", ...args], { cwd: repo, stderr: "pipe", ...(input === undefined ? {} : { stdin: Buffer.from(input) }) });
  if (got.exitCode) throw new Error(got.stderr.toString());
  return got.stdout;
};
const git = (...args: string[]) => raw(args).toString().trim();
const indexSize = () => raw(["ls-files", "--stage", "-z"]).length;
// 给 macOS 的临时目录前缀和最长 220 字节的文件名留空间。总字节数仍由 fill 精确补齐。
const deep = ["a", "b", "c"].map(one => one.repeat(160)).join("/");

/** 用很长的路径凑出刚好这么大的清单，文件都是真的。 */
function fill(size: number): string[] {
  const usual = ROW + deep.length + 1 + 20, count = Math.floor(size / usual);
  let extra = size - count * usual;
  const paths = Array.from({ length: count }, (_, at) => {
    const more = Math.min(extra, 200);
    extra -= more;
    return `${deep}/${String(at).padStart(20 + more, "0")}`;
  });
  mkdirSync(join(repo, deep), { recursive: true });
  for (const path of paths) writeFileSync(join(repo, path), "same\n");
  git("add", ".");
  git("commit", "-qm", "A");
  expect(indexSize()).toBe(size);
  return paths;
}
async function inspect() {
  const hands = await openHands({ dir: join(dir, "hands"), home: dir, now: Date.now, rules: () => ({}), coders: () => [], isolate: async () => false });
  return hands.inspectTarget({ v: 1, probeId: "large", nodeId: "local", cwd: "~/repo", block: [], kind: "local", includeDirty: true }, () => undefined);
}
/** 直接核对，能在两次扫描之后插一手。 */
function check(afterScans: () => void = () => undefined, signal?: AbortSignal) {
  const real = gitAt(repo, join(repo, ".git"), signal);
  let scans = 0;
  const watched = Object.assign(async (...args: Parameters<typeof real>) => {
    const got = await real(...args);
    if (args[0].includes("status") && ++scans === 2) afterScans();
    return got;
  }, { index: () => real.index() });
  return workingFiles({
    git: watched, root: repo, head: git("rev-parse", "HEAD"), log: () => undefined, allowedPath: () => true,
    door: new FileDoor({ home: dir, work: dir, backup: dir, rules: () => ({}) }),
    refuse: (reason: InspectReason): never => { throw new InspectionError(reason); },
  });
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "xw-index-")));
  repo = join(dir, "repo");
  mkdirSync(repo);
  git("init", "-qb", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

for (const [name, size] of [["差一点到", OLD_LIMIT - 1], ["刚好等于", OLD_LIMIT], ["刚超过", OLD_LIMIT + 1], ["远超过", OLD_LIMIT * 3]] as const) {
  test(`文件清单${name}旧上限，干净仓库都核对得完`, async () => {
    fill(size);
    expect(await inspect()).toMatchObject({ ok: true, facts: { dirty: [] } });
  });
}

test("清单很大时，暂存的、没暂存的、没跟踪的改动照样分得清", async () => {
  const paths = fill(OLD_LIMIT * 2), staged = paths[0], edited = paths.at(-1)!;
  writeFileSync(join(repo, staged), "staged\n");
  git("add", staged);
  writeFileSync(join(repo, edited), "edited\n");
  writeFileSync(join(repo, "new.txt"), "new\n");
  const got = await inspect();
  if (!got.ok || got.kind !== "local") throw new Error("没有工作区快照");
  expect(got.facts.dirty!.map(({ path, index, worktree }) => [path, index, worktree]).sort()).toEqual([
    [staged, "M", "."], [edited, ".", "M"], ["new.txt", "?", "?"],
  ].sort());
});

test("扫完以后暂存区又变了，再大的清单也看得出来", async () => {
  const paths = fill(OLD_LIMIT * 2), last = paths.at(-1)!;
  expect(await check()).toEqual([]);
  await expect(check(() => git("update-index", "--chmod=+x", last))).rejects.toMatchObject({ reason: "changed" });
});

test("子模块排在很大的清单最后，也不会漏掉", async () => {
  fill(OLD_LIMIT * 2);
  raw(["update-index", "--add", "--cacheinfo", `160000,${git("rev-parse", "HEAD")},zz-module`]);
  expect(await inspect()).toMatchObject({ ok: false, reason: "unsupported" });
});

test("文件名里带着子模块的记号，不当成子模块", async () => {
  mkdirSync(join(repo, dirname("x/160000 y")), { recursive: true });
  writeFileSync(join(repo, "x/160000 y"), "one\n");
  writeFileSync(join(repo, "160000 z"), "one\n");
  git("add", ".");
  git("commit", "-qm", "A");
  expect(await inspect()).toMatchObject({ ok: true, facts: { dirty: [] } });
});

test("清单没读完就不放行：索引坏了、被叫停都算没核对上", async () => {
  fill(OLD_LIMIT * 2);
  const stop = new AbortController();
  stop.abort();
  await expect(gitAt(repo, join(repo, ".git"), stop.signal).index()).rejects.toMatchObject({ reason: "timeout" });
  const late = new AbortController(), reading = gitAt(repo, join(repo, ".git"), late.signal).index();
  late.abort();
  await expect(reading).rejects.toMatchObject({ reason: "timeout" });
  writeFileSync(join(repo, ".git/index"), "broken");
  await expect(gitAt(repo, join(repo, ".git")).index()).rejects.toBeInstanceOf(InspectionError);
  expect(await inspect()).toMatchObject({ ok: false });
});
