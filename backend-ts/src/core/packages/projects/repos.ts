import { spawnSync } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { MINUTE } from "../../clock.ts";

/** 一台电脑上的一个仓库。remote 是去掉密码、只留一种写法的地址，两台电脑靠它认出是同一个。 */
export interface Repo { path: string; remote: string | null; usedAt: number }

const inside = (path: string, dir: string) => path === dir || path.startsWith(dir + sep);
const real = (path: string) => { try { return realpathSync(path); } catch { return undefined; } };
/** 认过的多久重认一次，一趟最多重认几个：每个都要跑 git，全挤在一起会卡住别的事。 */
const FRESH = 10 * MINUTE, AGAIN = 4;

/** git@、https:// 两种写法算一样，用户名和密码不要。本机路径在别的电脑上说明不了什么，不算。 */
export function addressOf(remote: string): string | null {
  const text = remote.trim(), url = /^[a-z][a-z+]*:\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(text) ?? (text.includes("://") ? null : /^(?:[^@/\s]+@)([^:/\s]+):(.+)$/.exec(text));
  if (!url || /^file:/i.test(text)) return null;
  const path = url[2].replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
  return path ? `${url[1]}/${path}`.toLowerCase() : null;
}

/** 这个目录属于哪个仓库。工作树算在主仓库头上。 */
function repoOf(cwd: string): { path: string; remote: string | null } | undefined {
  const git = (...args: string[]) => { const run = spawnSync("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], { cwd, encoding: "utf8", timeout: 5000 }); return run.status === 0 ? run.stdout.trim() : ""; };
  const [top, common] = git("rev-parse", "--show-toplevel", "--git-common-dir").split("\n");
  if (!top || !common) return undefined;
  const shared = isAbsolute(common) ? common : resolve(cwd, common);
  const urls = git("config", "--get-regexp", "^remote\\..*\\.url$").split("\n").filter(Boolean).map(line => /^remote\.(.+)\.url (.*)$/.exec(line)!);
  return { path: real(basename(shared) === ".git" ? dirname(shared) : top) ?? top, remote: addressOf((urls.find(one => one?.[1] === "origin") ?? urls[0])?.[2] ?? "") };
}

/** 主人和玄武在这台电脑的哪些仓库里干过活。known 是以前登记过的，还在就也答。 */
export function openRepos(o: { home: string; now(): number; /** 主人不让看的、藏着的。 */ skip(path: string): boolean; worked(): Array<{ cwd: string; at: number }>; /** 只给测试换。 */ look?: typeof repoOf }): (known?: string[], manual?: string[]) => Repo[] {
  const cache = new Map<string, { at: number; repo: ReturnType<typeof repoOf> }>();
  const temps = [...new Set([tmpdir(), "/tmp", "/var/tmp", "/dev/shm"].flatMap(dir => real(dir) ?? []))];
  let spare = 0;
  const look = (cwd: string) => {
    if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) return undefined;
    const had = cache.get(cwd);
    if (had && (o.now() - had.at < FRESH || --spare < 0)) return had.repo;
    const repo = (o.look ?? repoOf)(cwd);
    cache.set(cwd, { at: o.now(), repo });
    return repo;
  };
  return (known = [], manual = []) => {
    const found = new Map<string, Repo>();
    spare = AGAIN;
    // 只查主人明确选过的目录。先核对原路径和实际路径，不能借软链接扩大范围。
    const chosen = new Set(manual);
    for (const path of chosen) {
      const cwd = path.replace(/^~(?=\/|$)/, () => o.home);
      if (!isAbsolute(cwd) || cwd === "/" || cwd === o.home || o.skip(cwd) || real(cwd) !== cwd) continue;
      if (!inside(cwd, o.home) && temps.some(dir => inside(cwd, dir))) continue;
      if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) continue;
      const repo = look(cwd);
      found.set(cwd, { path: cwd, remote: repo?.path === cwd ? repo.remote : null, usedAt: 0 });
    }
    for (const { cwd, at } of [...o.worked(), ...known.filter(path => !chosen.has(path)).map(path => ({ cwd: path.replace(/^~(?=\/|$)/, o.home), at: 0 }))]) {
      const repo = look(cwd);
      // 主目录本身放在临时目录里的只有考题，那种照样算。
      if (!repo || repo.path === o.home || o.skip(repo.path) || (!inside(repo.path, o.home) && temps.some(dir => inside(repo.path, dir)))) continue;
      const had = found.get(repo.path);
      if (had) had.usedAt = Math.max(had.usedAt, at); else found.set(repo.path, { ...repo, usedAt: at });
    }
    return [...found.values()].sort((a, b) => b.usedAt - a.usedAt || a.path.localeCompare(b.path));
  };
}
export const shorten = (path: string, home?: string) => home && inside(path, home) ? join("~", path.slice(home.length)).replace(/\/$/, "") : path;
