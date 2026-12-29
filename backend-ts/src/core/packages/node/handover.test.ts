import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reviewFiles, reviewNeeded } from "../delivery/changeChecks.ts";
import { handedOver, startFacts } from "../delivery/handover.ts";
import { workshop } from "../delivery/shopFixture.ts";
import type { FileRules } from "../files.ts";
import { type Handover, type HandoverFields, isHandoverResult, readHandover } from "./handover.ts";

let dir: string, repo: ReturnType<typeof workshop>, first: string;
const ask = (fields: HandoverFields = {}, cwd = "~/repo") => ({ v: 1 as const, nodeId: "local", cwd, block: [], ...fields });
const read = (fields: HandoverFields = {}, cwd?: string, rules: FileRules = {}) => readHandover(ask(fields, cwd), { home: dir, work: join(dir, "work"), rules, log: () => undefined });
const seen = async (fields: HandoverFields = {}, cwd?: string) => {
  const got = await read(fields, cwd);
  expect(isHandoverResult(got, ask(fields, cwd))).toBe(true);
  if (!got.ok) throw new Error(got.reason);
  return got as Handover;
};

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "xw-handover-")));
  mkdirSync(join(dir, "repo"));
  repo = workshop(join(dir, "repo"));
  repo.git("init", "-qb", "main"); repo.git("config", "user.name", "Fixture"); repo.git("config", "user.email", "fixture@example.invalid");
  repo.write("a.txt", "一\n"); repo.write("b.txt", "二\n");
  first = repo.commit("第一个", "a.txt", "b.txt");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("从哪个提交起多了哪几个，每个动了哪些文件，旧的在前；图片另外标出来", async () => {
  repo.write("a.txt", "一一\n"); repo.write("有 空格.txt", "三\n");
  const one = repo.commit("改 a，加一个", "a.txt", "有 空格.txt");
  repo.write("图.png", Uint8Array.from([0x89, 0x50, 0, 1]));
  const two = repo.commit("加图", "图.png");
  const got = await seen({ base: first });
  expect(got.commits).toEqual([{ oid: one, subject: "改 a，加一个", paths: ["a.txt", "有 空格.txt"] }, { oid: two, subject: "加图", paths: ["图.png"], binary: ["图.png"] }]);
  expect(got).toMatchObject({ total: 2, tip: two, hasRemote: false, loose: [], looseTotal: 0, repository: { root: repo.path, branch: "refs/heads/main", head: two, objectFormat: "sha1" } });
  expect((await seen()).commits).toEqual([]);
  expect((await seen({ base: null })).commits.map(row => row.oid)).toEqual([first, one, two]);
  expect((await seen({ base: first, tip: one })).commits.map(row => row.oid)).toEqual([one]);
});

test("只报合并提交号，按第一父提交列出合进来的 48 个文件，复查跳过图片", async () => {
  repo.git("switch", "-qc", "topic");
  const pages = Array.from({ length: 47 }, (_, i) => `pages/${String(i).padStart(2, "0")}.html`);
  for (const page of pages) repo.write(page, "新页面\n");
  repo.write("icon.png", Uint8Array.from([0x89, 0x50, 0, 1]));
  const topic = repo.commit("加页面", ...pages, "icon.png");
  repo.git("switch", "-q", "main");
  repo.append("a.txt", "主分支自己的改动\n");
  const base = repo.commit("只改主分支", "a.txt"), start = startFacts(await seen(), base);
  repo.git("merge", "--no-ff", "-qm", "合入页面", "topic");
  const tip = repo.head(), got = await seen({ base, tip });
  expect(got.commits.map(one => one.oid)).toEqual([topic, tip]);
  const candidate = handedOver({ start, seen: got, said: `提交：${tip}`, branch: start.branch });
  expect(candidate.commits).toEqual([{ oid: tip, subject: "合入页面", paths: ["icon.png", ...pages], binary: ["icon.png"] }]);
  expect(candidate.paths).toEqual(["icon.png", ...pages]);
  expect(reviewNeeded("合入页面", candidate.paths)).toBe(true);
  expect(reviewFiles(candidate.commits!)).toEqual(pages);
});

test("合并提交也只列前一百个文件，剩余数量照实说", async () => {
  repo.git("switch", "-qc", "topic");
  const names = Array.from({ length: 103 }, (_, i) => `many/${i}.txt`);
  for (const name of names) repo.write(name, "x");
  repo.commit("加文件", ...names);
  repo.git("switch", "-q", "main");
  repo.git("merge", "--no-ff", "-qm", "合入文件", "topic");
  const got = await seen({ base: first });
  expect(got.commits.at(-1)).toEqual({ oid: repo.head(), subject: "合入文件", paths: names.sort().slice(0, 100), more: 3 });
});

test("刚建的仓库一个提交都没有，也答得上来", async () => {
  mkdirSync(join(dir, "new"));
  const fresh = workshop(join(dir, "new"));
  fresh.git("init", "-qb", "main"); fresh.write("a.txt", "一\n");
  expect(await seen({ base: null }, "~/new")).toMatchObject({ commits: [], total: 0, tip: null, loose: [{ path: "a.txt", size: 4 }], repository: { branch: "refs/heads/main", head: null } });
});

test("没提交的最近动过的在前，删掉的、整个目录的都算；主人自己设了忽略的不列", async () => {
  writeFileSync(join(dir, ".gitconfig"), `[core]\n\texcludesFile = ${join(dir, "ignore")}\n`);
  writeFileSync(join(dir, "ignore"), ".DS_Store\n");
  repo.write(".DS_Store", "x"); repo.write("新的/一.txt", "1"); repo.write("新的/二.txt", "2");
  repo.append("a.txt", "改过\n"); rmSync(join(repo.path, "b.txt"));
  const { loose, looseTotal } = await seen();
  expect(looseTotal).toBe(3);
  expect(loose!.map(one => one.path).sort()).toEqual(["a.txt", "b.txt", "新的/"]);
  expect(loose!.at(-1)).toEqual({ path: "b.txt", at: 0, size: 0 });
});

test("要打包的那几处里有没有没提交的，目录套目录两头都认", async () => {
  repo.write("site/new/x.html", "x"); repo.append("a.txt", "改过\n"); repo.write("sites.txt", "名字像，不是");
  expect((await seen({ within: ["site", "b.txt"] })).within).toEqual(["site/"]);
  expect((await seen({ within: ["site/new/x.html", "a.txt"] })).within!.sort()).toEqual(["a.txt", "site/"]);
  expect((await seen({ within: ["b.txt"] })).within).toEqual([]);
});

test("那个提交还在不在分支上；原来的提交被改写了也看得出来", async () => {
  repo.write("a.txt", "一一\n");
  const mine = repo.commit("我的", "a.txt");
  expect((await seen({ tip: mine, branch: "refs/heads/main" })).on).toBe(true);
  repo.git("switch", "-qc", "other", first);
  expect(await seen({ tip: mine, branch: "refs/heads/main", base: first })).toMatchObject({ on: true, repository: { branch: "refs/heads/other", head: first }, commits: [{ oid: mine }] });
  expect((await seen({ tip: mine, branch: "refs/heads/other" })).on).toBe(false);
  expect((await seen({ tip: mine, branch: "refs/heads/没有这个" })).on).toBe(false);
  repo.git("switch", "-q", "main"); repo.git("commit", "-q", "--amend", "-m", "改写了");
  expect(await seen({ tip: mine, branch: "refs/heads/main" })).toMatchObject({ on: false });
  expect(await seen({ base: mine })).toMatchObject({ lost: 1, total: 1, commits: [{ subject: "改写了" }] });
});

test("要推的一段里带着私钥，后来删掉了也说得出是哪个提交的哪个文件；只是把旧的删掉不算", async () => {
  const key = `-----BEGIN ${"PRIVATE"} KEY-----\nZmFrZQ==\n`;
  repo.write("keys/deploy.pem", key);
  const bad = repo.commit("不小心带上了", "keys/deploy.pem");
  repo.git("rm", "-q", "keys/deploy.pem"); repo.git("commit", "-qm", "删掉");
  const gone = repo.head();
  repo.write("a.txt", "干净的\n");
  repo.commit("后面的", "a.txt");
  expect((await seen({ base: first, scan: true })).keys).toEqual([{ oid: bad, path: "keys/deploy.pem" }]);
  expect((await seen({ base: bad, scan: true })).keys).toEqual([]);
  expect((await seen({ base: gone, scan: true })).keys).toEqual([]);
  expect((await seen({ base: first })).keys).toBeUndefined();
});

test("新增的提交太多，只列最近两百个，总数照实说；一个提交动了很多文件只列一百个", async () => {
  const names = Array.from({ length: 130 }, (_, i) => `many/${i}.txt`);
  for (const name of names) repo.write(name, "x");
  repo.commit("一百三十个文件", ...names);
  const big = await seen({ base: first });
  expect(big.commits[0]).toMatchObject({ more: 30 });
  expect(big.commits[0].paths).toHaveLength(100);
  const tree = repo.git("rev-parse", "HEAD^{tree}");
  let tip = repo.head();
  for (let i = 0; i < 205; i++) tip = repo.git("commit-tree", tree, "-p", tip, "-m", `空的 ${i}`);
  repo.git("update-ref", "refs/heads/main", tip);
  const many = await seen({ base: first });
  expect(many.total).toBe(206);
  expect(many.commits).toHaveLength(200);
  expect(many.commits.at(-1)!.subject).toBe("空的 204");
});

test("git worktree 拉出来的那一份、仓库里面的目录，都照样看", async () => {
  repo.git("worktree", "add", "-q", "-b", "side", join(dir, "tree"));
  const tree = workshop(join(dir, "tree"));
  tree.write("sub/c.txt", "三\n");
  const side = tree.commit("支线", "sub/c.txt");
  expect(await seen({ base: first }, "~/tree/sub")).toMatchObject({ commits: [{ oid: side, paths: ["sub/c.txt"] }], repository: { root: tree.path, commonDir: join(repo.path, ".git"), branch: "refs/heads/side" } });
});

test("主人不让看的目录、不是仓库的目录、问法不对的，都不答", async () => {
  mkdirSync(join(dir, "plain"));
  expect(await read({}, "~/plain")).toEqual({ ok: false, reason: "notGit" });
  expect(await read({}, "~/没有")).toEqual({ ok: false, reason: "notGit" });
  expect(await read({}, "~/repo", { block: ["~/repo"] })).toEqual({ ok: false, reason: "denied" });
  expect(await read({}, "/etc")).toEqual({ ok: false, reason: "denied" });
  expect(await read({ base: "f".repeat(40) })).toEqual({ ok: false, reason: "missingObject" });
  expect(await readHandover({ ...ask(), nope: 1 }, { home: dir, work: dir, rules: {}, log: () => undefined })).toEqual({ ok: false, reason: "denied" });
});
