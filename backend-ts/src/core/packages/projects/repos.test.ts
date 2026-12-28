import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addressOf, openRepos } from "./repos.ts";

/** 考题：一台电脑说得出主人和玄武在哪些仓库里干过活。见 projects.md 第 2 节。 */
const root = realpathSync(mkdtempSync(join(tmpdir(), "xuanwu-repos-"))), outside = realpathSync(mkdtempSync(join(tmpdir(), "xuanwu-repos-out-")));
afterAll(() => { for (const dir of [root, outside]) rmSync(dir, { recursive: true, force: true }); });
const git = (cwd: string, ...args: string[]) => { const run = Bun.spawnSync(["git", "-c", "user.name=a", "-c", "user.email=a@example.test", ...args], { cwd }); if (run.exitCode) throw new Error(run.stderr.toString()); };
function repo(path: string, remote?: string): string {
  mkdirSync(path, { recursive: true });
  git(path, "init", "-q", "-b", "main");
  if (remote) git(path, "remote", "add", "origin", remote);
  return path;
}

test("同一个远程地址的几种写法算一样；地址里带的密码不报出去", () => {
  for (const same of ["git@github.com:Me/Moka.git", "https://github.com/me/moka", "https://github.com/me/moka.git/", "ssh://git@github.com:22/me/moka.git", "https://me:ghp_secret@github.com/me/moka.git"]) expect(addressOf(same)).toBe("github.com/me/moka");
  expect(addressOf("/srv/git/moka.git")).toBeNull(); // 本机路径在别的电脑上说明不了什么
  expect(addressOf("")).toBeNull();
});

test("在仓库的哪一层干活都算这个仓库；工作树算在主仓库头上；临时目录、主目录本身、不是仓库的、不让看的不算", () => {
  const moka = repo(join(root, "code/moka"), "https://me:ghp_secret@github.com/me/moka.git"), bare = repo(join(root, "code/没推过"));
  mkdirSync(join(moka, "src/深处"), { recursive: true });
  git(moka, "commit", "-q", "--allow-empty", "-m", "开头");
  git(moka, "worktree", "add", "-q", join(root, "code/moka-修毛病"));
  const secret = repo(join(root, "code/不让看")), temp = repo(join(outside, "x"));
  repo(root);
  mkdirSync(join(root, "随手"), { recursive: true });
  const cwds = [[join(moka, "src/深处"), 10], [join(root, "code/moka-修毛病"), 30], [moka, 20], [bare, 5], [secret, 9], [temp, 9], [root, 9], [join(root, "code"), 9], [join(root, "早删了"), 9]] as const;
  const scan = openRepos({ home: root, now: () => 0, skip: path => path === secret, worked: () => cwds.map(([cwd, at]) => ({ cwd, at })) });
  expect(scan()).toEqual([{ path: moka, remote: "github.com/me/moka", usedAt: 30 }, { path: bare, remote: null, usedAt: 5 }]);
});

test("以前登记过、最近没用的，问到就答还在不在；挪走了的不答", () => {
  const old = repo(join(root, "code/old"), "git@github.com:me/old.git");
  const scan = openRepos({ home: root, now: () => 0, skip: () => false, worked: () => [] });
  expect(scan(["~/code/old", "~/code/没有了", "~/随手"])).toEqual([{ path: old, remote: "github.com/me/old", usedAt: 0 }]);
});

test("认过的仓库过期了，一次只重认几个，不会每隔十分钟把几百个目录一起再问一遍", () => {
  const cwds = Array.from({ length: 30 }, (_, i) => { const path = join(root, `很多/${i}`); mkdirSync(path, { recursive: true }); return path; });
  let at = 0, asked = 0;
  const scan = openRepos({ home: root, now: () => at, skip: () => false, worked: () => cwds.map(cwd => ({ cwd, at: 1 })), look: cwd => { asked++; return { path: cwd, remote: null }; } });
  expect([scan().length, asked]).toEqual([30, 30]);
  at = 11 * 60_000; asked = 0;
  expect(scan().length).toBe(30);
  expect(asked).toBeLessThan(6);
  for (let i = 0; i < 10; i++) scan();
  expect(asked).toBe(30); // 分几次，都会轮到
});

test("普通目录只在手动指定时登记，复查时不提升为父仓库，已删的目录不会继续上报", () => {
  const folder = join(root, "plain");
  mkdirSync(folder);
  const scan = openRepos({ home: root, now: () => 1, worked: () => [], skip: () => false });
  expect(scan(["~/plain"])).toEqual([]);
  expect(scan([], ["~/plain"])).toEqual([{ path: folder, remote: null, usedAt: 0 }]);
  rmSync(folder, { recursive: true });
  expect(scan([], ["~/plain"])).toEqual([]);
});
