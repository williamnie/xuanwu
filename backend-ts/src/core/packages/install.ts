import { chinese } from "../words.ts";
import { spawn } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { Type } from "typebox";
import type { Receipt } from "../journal.ts";
import type { Package } from "../package.ts";
import { BUILT, inside, readSkill, type Skills } from "../skills.ts";
import { type Env, loginEnv } from "./open.ts";

const MOST_BYTES = 300_000_000;
const MOST_FILES = 10_000;
const SECONDS = 150;
const DEPTH = 7;
class Trouble extends Error {}

/** 拿下来的一份：从哪个目录里找技能，是哪个版本。 */
interface Got { dir: string; commit?: string }
interface Found { name: string; when: string; dir: string }

/** 仓库里的一处：哪个仓库，后面跟着分支和路径。 */
function repoOf(from: string): { url: string; rest: string[]; hub?: string } | undefined {
  const text = from.replace(/[?#].*$/, "").replace(/\/+$/, "");
  const page = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)(?:\/(?:tree|blob|raw)\/(.+))?$/.exec(text);
  const raw = /^https?:\/\/raw\.githubusercontent\.com\/([\w.-]+)\/([\w.-]+)\/(?:refs\/heads\/)?(.+)$/.exec(text);
  const short = /^([\w-][\w.-]*)\/([\w.-]+)$/.exec(text);
  const [, owner, name, rest = ""] = page ?? raw ?? short ?? [];
  if (owner) return { url: `https://github.com/${owner}/${name.replace(/\.git$/, "")}`, hub: `${owner}/${name.replace(/\.git$/, "")}`, rest: rest.split("/").filter(Boolean).map(part => { try { return decodeURIComponent(part); } catch { return part; } }) };
  return /^(git@|ssh:\/\/|file:\/\/)|^https?:\/\/.*\.git$/.test(text) ? { url: text, rest: [] } : undefined;
}
const packed = (path: string) => /\.(zip|skill|tar|tgz|tar\.gz|tar\.bz2|tar\.xz)$/i.test(path);

/** 从一个地址装技能：拉下来，找到 SKILL.md，整个目录搬进来。里面的东西一个都不执行，要装什么程序由 agent 看了说明自己来。 */
export function installPackage({ skills, env = loginEnv }: { skills: Skills; env?(): Promise<Env> }): Package {
  async function command(name: string, args: string[], signal?: AbortSignal, cwd?: string): Promise<string> {
    const own = await env();
    return await new Promise((yes, no) => {
      const child = spawn(name, args, { cwd, signal, timeout: SECONDS * 1000, stdio: ["ignore", "pipe", "pipe"], env: { ...own, GIT_TERMINAL_PROMPT: "0", GIT_LFS_SKIP_SMUDGE: "1", GIT_SSH_COMMAND: "ssh -o BatchMode=yes" } });
      let out = "", problem = "";
      child.stdout.setEncoding("utf8").on("data", (part: string) => { out += part; });
      child.stderr.setEncoding("utf8").on("data", (part: string) => { problem += part; });
      child.on("error", error => no(new Trouble(signal?.aborted ? "被叫停了" : error.message)));
      child.on("close", code => code === 0 ? yes(out.trim()) : no(new Trouble(problem.trim().slice(-600) || `${name} 退出码 ${code ?? `没有，可能超过了 ${SECONDS} 秒`}`)));
    });
  }

  async function clone({ url, rest, hub }: NonNullable<ReturnType<typeof repoOf>>, to: string, signal?: AbortSignal): Promise<Got> {
    let ref: string | undefined, commit: string | undefined, path = rest;
    if (rest.length) {
      // 分支名里可以有斜杠，照远端真有的认。
      const refs = (await command("git", ["ls-remote", "--heads", "--tags", url], signal).catch(() => "")).split("\n").map(line => line.replace(/^\S+\s+refs\/(heads|tags)\//, ""));
      ref = refs.filter(one => one && `${rest.join("/")}/`.startsWith(`${one}/`)).sort((a, b) => b.length - a.length)[0];
      if (!ref && /^[0-9a-f]{7,40}$/.test(rest[0])) commit = rest[0];
      path = rest.slice(ref ? ref.split("/").length : 1);
    }
    const how = commit ? [] : ["--depth", "1", ...(ref ? ["--branch", ref] : [])];
    try { await command("git", ["clone", "-q", ...how, "--", url, to], signal); } catch (error) {
      // 私有仓库：git 自己没登录，gh 登录了也行。
      if (!hub || signal?.aborted) throw error;
      rmSync(to, { recursive: true, force: true });
      await command("gh", ["repo", "clone", hub, to, "--", "-q", ...how], signal).catch(() => { throw error; });
    }
    if (commit) await command("git", ["checkout", "-q", commit], signal, to);
    const dir = resolve(to, ...path);
    if (!inside(to, dir) || !existsSync(dir)) throw new Trouble(`仓库里没有 ${path.join("/")}`);
    return { dir: statSync(dir).isFile() ? dirname(dir) : dir, commit: await command("git", ["rev-parse", "HEAD"], signal, to) };
  }

  async function unpack(file: string, to: string, signal?: AbortSignal): Promise<Got> {
    mkdirSync(to, { recursive: true });
    if (/\.(zip|skill)$/i.test(file)) await command("unzip", ["-q", "-o", file, "-d", to], signal); else await command("tar", ["-xf", file, "-C", to], signal);
    return { dir: to };
  }

  async function get(from: string, temp: string, signal?: AbortSignal): Promise<Got> {
    const local = resolve((await env()).HOME ?? "/", from.replace(/^~(?=\/|$)/, (await env()).HOME ?? "~"));
    if (!/^[a-z]+:\/\//.test(from) && existsSync(local)) {
      if (statSync(local).isDirectory()) return { dir: local };
      return packed(local) ? await unpack(local, join(temp, "got"), signal) : { dir: dirname(local) };
    }
    const repo = repoOf(from);
    if (repo) return await clone(repo, join(temp, "got"), signal);
    if (!/^https?:\/\//.test(from)) throw new Trouble(`没有 ${from} 这个文件或目录，也不像网址`);
    const path = new URL(from).pathname;
    if (!packed(path) && !/\.md$/i.test(path)) return await clone({ url: from, rest: [] }, join(temp, "got"), signal);
    const answer = await fetch(from, { signal: AbortSignal.any([AbortSignal.timeout(SECONDS * 1000), ...(signal ? [signal] : [])]) });
    if (!answer.ok) throw new Trouble(`网站回了 ${answer.status}`);
    const bytes = new Uint8Array(await answer.arrayBuffer());
    if (bytes.length > MOST_BYTES) throw new Trouble("太大了");
    if (packed(path)) { const file = join(temp, basename(path)); writeFileSync(file, bytes); return await unpack(file, join(temp, "got"), signal); }
    mkdirSync(join(temp, "got")); writeFileSync(join(temp, "got/SKILL.md"), bytes);
    return { dir: join(temp, "got") };
  }

  return { id: "install", actions: [{
    name: "install_skill", level: "change", waits: true, mainOnly: true,
    description: "装一个技能，或者更新装过的。给地址就行：GitHub 仓库、仓库里的一个目录或 SKILL.md、别的 git 地址、网上的压缩包，或者主人电脑上的目录和压缩包（主人的 Claude、Codex 用的技能在 ~/.claude/skills、~/.codex/skills、~/.agents/skills）。装完会给你说明全文和文件清单：照说明把它要的程序装好，真的用一次，再告诉主人它能干什么、试出来怎样、还差他做什么。",
    params: Type.Object({
      from: Type.String({ description: "地址，照主人给的写", minLength: 1 }),
      names: Type.Optional(Type.Array(Type.String(), { description: "那里有好几个技能时，装哪几个。看不出主人要哪个就先不填，拿到清单再问" })),
    }),
    preview: ({ from, names }: { from: string; names?: string[] }, t = chinese) => t("安装技能：{0}{1}", names?.length ? t("{0}，来自 ", names.join(t("、"))) : "", from),
    about: ({ from }: { from: string }) => from,
    run: async ({ from, names }: { from: string; names?: string[] }, _id, signal): Promise<Receipt> => {
      mkdirSync(dirname(skills.dir), { recursive: true });
      // 跟技能放在同一个盘上，换上去只是改个名字。
      const temp = realpathSync(mkdtempSync(join(dirname(skills.dir), ".skill-")));
      try {
        let got: Got;
        try { got = await get(from.trim(), temp, signal); } catch (error) { return { ok: false, text: `没拿下来：${error instanceof Error ? error.message : String(error)}` }; }
        const found = findSkills(got.dir, from);
        if (!found.length) return { ok: false, text: "那里没有 SKILL.md，或者 SKILL.md 开头没写 description，不是能直接装的技能" };
        const list = found.map(one => `- ${one.name}：${one.when.slice(0, 200)}`).join("\n");
        const picked = names?.length ? found.filter(one => names.includes(one.name)) : found.length === 1 ? found : [];
        if (!picked.length || (names?.length && picked.length < new Set(names).size)) return { ok: false, text: `那里有 ${found.length} 个技能，还没装。照主人的话挑，用 names 再装一次；看不出要哪个就问他：\n${list}` };
        const texts = picked.map(one => {
          const ready = join(temp, `ready-${one.name}`), skipped = copy(one.dir, ready);
          const old = skills.adopt(ready, one.name, { from, commit: got.commit, at: Date.now() });
          return `${old ? `更新了技能“${one.name}”，旧的留在 ${old}` : `装上了技能“${one.name}”`}${skipped.length ? `。这几个是指到外面去的快捷方式，没拿：${skipped.join("、")}` : ""}\n\n${skills.show(one.name)}`;
        });
        return { ok: true, text: texts.join("\n\n————\n\n") };
      } catch (error) {
        return { ok: false, text: `没装成：${error instanceof Error ? error.message : String(error)}` };
      } finally { rmSync(temp, { recursive: true, force: true }); }
    },
  }] };
}

/** 从浅到深找。一个技能目录里面的不再往下找；同名的取最浅的那份。 */
function findSkills(top: string, from: string): Found[] {
  const found: Found[] = [];
  let level = [top];
  for (let depth = 0; level.length && depth <= DEPTH; depth++) {
    const next: string[] = [];
    for (const dir of level) {
      const skill = readSkill(join(dir, "SKILL.md"));
      if (skill) {
        const plain = (text: string) => text.trim().replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 64);
        const name = plain(skill.name ?? "") || plain(dir === top ? from.replace(/\/+$/, "").split("/").at(-1)!.replace(/\.\w+$/, "") : basename(dir)) || "未命名";
        if (!found.some(one => one.name === name)) found.push({ name, when: skill.when, dir });
      } else for (const entry of readdirSync(dir, { withFileTypes: true })) if (entry.isDirectory() && !BUILT.includes(entry.name)) next.push(join(dir, entry.name));
    }
    level = next.sort((a, b) => Number(basename(a).startsWith(".")) - Number(basename(b).startsWith(".")) || (a < b ? -1 : 1));
  }
  return found;
}

/** 搬一份。指到这个目录外面的快捷方式不跟过去，返回没拿的。 */
function copy(from: string, to: string): string[] {
  const top = realpathSync(from), skipped: string[] = [];
  let bytes = 0, count = 0;
  const walk = (dir: string, out: string, name: string, depth: number) => {
    mkdirSync(out, { recursive: true });
    for (const entry of readdirSync(dir)) {
      if (BUILT.includes(entry)) continue;
      const at = join(dir, entry), label = join(name, entry);
      let real = at;
      if (lstatSync(at).isSymbolicLink()) {
        try { real = realpathSync(at); } catch { skipped.push(label); continue; }
        if (!inside(top, real)) { skipped.push(label); continue; }
      }
      const info = statSync(real);
      if (info.isDirectory()) { if (depth > 30) throw new Trouble("目录套得太深"); walk(real, join(out, entry), label, depth + 1); continue; }
      if (!info.isFile()) { skipped.push(label); continue; }
      bytes += info.size; count += 1;
      if (bytes > MOST_BYTES || count > MOST_FILES) throw new Trouble(`太大了，最多 ${MOST_BYTES / 1_000_000} MB、${MOST_FILES} 个文件`);
      copyFileSync(real, join(out, entry));
      chmodSync(join(out, entry), info.mode & 0o100 ? 0o755 : 0o644);
    }
  };
  walk(top, to, "", 0);
  return skipped;
}
