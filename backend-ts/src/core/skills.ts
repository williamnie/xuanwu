import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, type Stats, statSync, utimesSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { Refused } from "./turn.ts";

export interface Skill { name: string; when: string }
export interface SkillAbout extends Skill { dir: string; /** SKILL.md 全文，连开头那段设置。 */ text: string; files: string[]; from?: string; commit?: string; at?: number; /** 停用了，它看不到。 */ off?: boolean; /** 哪个插件带的。跟着插件走，存不了也删不掉。 */ plugin?: string }

interface File { path: string; text: string }
const written = (name: string, when: string, steps: string, files: File[]): File[] => [{ path: "SKILL.md", text: `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(when.replace(/\s+/g, " ").trim())}\n---\n\n${steps.trim()}\n` }, ...files];

/** 装它时跑出来的东西，不算技能自己的文件：不列、不带去别的电脑。 */
export const BUILT = [".git", "node_modules", ".venv", "venv", "__pycache__", ".DS_Store"];
/** 从哪来，记在技能目录里。 */
const ORIGIN = ".xuanwu.json";
const MOST_FILES = 400;
const MOST_TEXT = 60_000;
/** 同一个技能留几份旧的。 */
const OLD = 5;
const NAME = /^[\p{L}\p{N}_-]{1,64}$/u;

/** 目录里的每个文件，相对路径。 */
export function filesIn(dir: string, under = ""): string[] {
  return readdirSync(join(dir, under), { withFileTypes: true }).filter(entry => !BUILT.includes(entry.name) && !(under === "" && entry.name === ORIGIN)).sort((a, b) => a.name < b.name ? -1 : 1)
    .flatMap(entry => entry.isDirectory() ? filesIn(dir, join(under, entry.name)) : [join(under, entry.name)]);
}
/** 看一份 SKILL.md。没有“什么时候用”的不算。 */
export function readSkill(file: string): { name?: string; when: string; steps: string; text: string } | undefined {
  try {
    const text = readFileSync(file, "utf8"), { frontmatter, body } = parseFrontmatter(text);
    const { name, description } = frontmatter as { name?: unknown; description?: unknown };
    return typeof description === "string" && description.trim() ? { name: typeof name === "string" ? name : undefined, when: description.replace(/\s+/g, " ").trim().slice(0, 1024), steps: body.trim(), text } : undefined;
  } catch { return undefined; } // 写坏的那一个不认，别的照用
}

/**
 * 技能：一个目录，里面一份 SKILL.md，还可以有脚本、例子、参考，跟别处通用的写法一样。里面对外的动作照样过关口。
 * 每个技能两份：dir 里的给命令跑，谁都能写，依赖也装在里面；原件在旁边的 -kept，只有存、装、删会动它。
 * 玄武看到的都是原件；命令改了 dir 里的，跑完就换回去。不然网页里夹的一句话，写进去就成了以后每次照做的规矩。
 */
export class Skills {
  private readonly kept: string;
  /** 插件带的：名字对着哪个插件、原件在哪。 */
  private readonly given = new Map<string, { plugin: string; dir: string }>();
  constructor(readonly dir: string) {
    this.kept = `${dir}-kept`;
    if (existsSync(this.kept)) return;
    // 以前只有一份，原来有的认下来。只认这一次。
    const first = `${this.kept}.new`;
    rmSync(first, { recursive: true, force: true }); mkdirSync(first, { recursive: true });
    if (existsSync(dir)) for (const entry of readdirSync(dir, { withFileTypes: true })) if (entry.isDirectory() && NAME.test(entry.name)) copyOwn(join(dir, entry.name), join(first, entry.name));
    renameSync(first, this.kept);
  }
  /** 有没有这个技能；有就给原件在哪。 */
  original(name: string): string | undefined { const at = this.home(name); return NAME.test(name) && existsSync(at) ? at : undefined; }
  /** 原件在哪。主人存过的优先，没有才看插件带的。 */
  private home(name: string): string { const own = join(this.kept, name); return existsSync(own) ? own : this.given.get(name)?.dir ?? own; }
  /** 哪个插件带的；主人自己存的没有。 */
  private plugin(name: string): string | undefined { return existsSync(join(this.kept, name)) ? undefined : this.given.get(name)?.plugin; }
  /** 一个插件带着这些技能，给空的就是拔掉了。 */
  provide(plugin: string, dirs: string[]): void {
    for (const [name, one] of this.given) if (one.plugin === plugin) { if (this.plugin(name)) rmSync(join(this.dir, name), { recursive: true, force: true }); this.given.delete(name); }
    for (const dir of dirs) this.given.set(basename(dir), { plugin, dir });
  }
  private names(): string[] { return [...new Set([...readdirSync(this.kept, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name), ...this.given.keys()])].filter(name => NAME.test(name)).sort(); }

  /** 把被改过的换回原样，新写出来的留着。返回换回了哪些。careful 是连内容一起比，不只看长度和时间。 */
  mend(only?: string, careful = false): string[] {
    const back: string[] = [];
    const walk = (name: string, under: string) => {
      for (const entry of readdirSync(join(this.home(name), under))) {
        const path = join(under, entry), from = join(this.home(name), path), to = join(this.dir, name, path), was = lstatSync(from), now = lstatSync(to, { throwIfNoEntry: false });
        if (was.isDirectory()) { if (place(to, was, now)) back.push(`${name}/${path}`); walk(name, path); } else if (!same(from, was, to, now, careful)) {
          rmSync(to, { recursive: true, force: true });
          cpSync(from, to, { verbatimSymlinks: true, preserveTimestamps: true });
          back.push(`${name}/${path}`);
        }
      }
    };
    for (const name of only === undefined ? this.names() : [only]) {
      const top = join(this.dir, name);
      mkdirSync(this.dir, { recursive: true });
      place(top, lstatSync(this.home(name)), lstatSync(top, { throwIfNoEntry: false }));
      walk(name, "");
    }
    return back;
  }

  /** 会的技能。all 连停用的也算。 */
  list(all = false): Skill[] {
    return this.names().flatMap(name => {
      const when = readSkill(join(this.home(name), "SKILL.md"))?.when;
      return when && (all || !this.origin(name).off) ? [{ name, when }] : [];
    });
  }
  steps(name: string): string { return this.known(name).steps; }
  about(name: string): SkillAbout {
    const { when, text } = this.known(name);
    return { name, when, dir: join(this.dir, name), text, files: filesIn(this.home(name)), ...this.origin(name), plugin: this.plugin(name) };
  }
  setOn(name: string, on: boolean): void { this.known(name); this.own(name); writeFileSync(join(this.kept, name, ORIGIN), JSON.stringify({ ...this.origin(name), off: on ? undefined : true })); this.mend(name); }
  private origin(name: string): Pick<SkillAbout, "from" | "commit" | "at" | "off"> { try { return JSON.parse(readFileSync(join(this.kept, name, ORIGIN), "utf8")) as SkillAbout; } catch { return {}; } } // 主人教的，没有来处
  /** 给它看的一整份：说明全文、放在哪、有哪些文件。 */
  show(name: string): string {
    const { dir, text, files, from } = this.about(name);
    return [`技能“${name}”在 ${dir}${from ? `，从 ${from} 装的` : ""}。跑它的脚本用 run_command，skill 填 ${name}，依赖可以装在里面；要改它自己的文件只能用 save_skill，用命令和改文件的工具都不算数；看里面别的文件，再调 use_skill 带上 file`,
      `里面的文件：\n${files.slice(0, MOST_FILES).map(file => `- ${file}`).join("\n")}${files.length > MOST_FILES ? `\n……还有 ${files.length - MOST_FILES} 个` : ""}`,
      `SKILL.md 全文：\n${clip(text)}`].join("\n\n");
  }
  /** 技能里的一个文件。 */
  read(name: string, file: string): string {
    this.known(name);
    const dir = realpathSync(this.home(name)), at = resolve(dir, file);
    if (!existsSync(at) || !inside(dir, realpathSync(at))) throw new Refused(`“${name}”里没有 ${file}`);
    if (statSync(at).isDirectory()) return filesIn(dir, file).join("\n") || "空目录";
    const bytes = readFileSync(at);
    if (bytes.subarray(0, 8000).includes(0)) throw new Refused(`${file} 不是文字文件，在 ${join(this.dir, name, file)}，用命令处理`);
    return clip(bytes.toString("utf8")) || "（空文件）";
  }
  /** 照这样存的话，会改哪几行。新的技能就是空的。 */
  changes(name: string, when: string, steps: string, files: File[] = []): string {
    this.own(name);
    const dir = join(this.kept, name), lines = (text: string) => text.split("\n").map(line => line.trim()).filter(Boolean), added: string[] = [], gone: string[] = [];
    this.file(name);
    for (const { path } of files) if (!inside(dir, resolve(dir, path)) || path.split(/[\\/]/).includes("..") || resolve(dir, path) === join(dir, "SKILL.md")) throw new Refused(`文件路径不对：${path}。写技能目录里的相对路径，SKILL.md 用 steps 写`);
    if (!existsSync(dir)) return "";
    for (const { path, text } of written(name, when, steps, files)) {
      const old = lines(statSync(join(dir, path), { throwIfNoEntry: false })?.isFile() ? readFileSync(join(dir, path), "utf8") : ""), now = lines(text);
      added.push(...now.filter(line => !old.includes(line))); gone.push(...old.filter(line => !now.includes(line)));
    }
    return [["加上", added], ["去掉", gone]].map(([word, list]) => list.length ? `${word as string}：\n${(list as string[]).join("\n")}` : "").filter(Boolean).join("\n") || "内容没变";
  }
  /** 主人教的。只换写到的文件，别的留着。返回改了哪几行。 */
  save(name: string, when: string, steps: string, files: File[] = []): string {
    const changed = this.changes(name, when, steps, files), dir = join(this.kept, name);
    if (changed) this.keepOld(name, true);
    for (const { path, text } of written(name, when, steps, files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
      if (text.startsWith("#!")) chmodSync(join(dir, path), 0o755);
    }
    this.mend(name, true);
    return changed;
  }
  /** 把一个准备好的目录换上来，原来的留底。返回旧的在哪。 */
  adopt(from: string, name: string, origin: { from: string; commit?: string; at: number }): string | undefined {
    this.file(name); this.own(name);
    writeFileSync(join(from, ORIGIN), JSON.stringify(origin));
    const at = join(this.kept, name), old = existsSync(at) ? this.keepOld(name) : undefined;
    try { renameSync(from, at); } catch (error) { if (old) renameSync(old, at); throw error; }
    rmSync(join(this.dir, name), { recursive: true, force: true });
    this.mend(name);
    return old;
  }
  /** 玄武本体带过来的一份，换成原件。这台装出来的依赖留着。 */
  carry(from: string, name: string): void {
    const at = join(this.kept, name), own = join(this.dir, name);
    this.file(name);
    rmSync(at, { recursive: true, force: true }); renameSync(from, at);
    if (existsSync(own)) for (const one of readdirSync(own)) if (!BUILT.includes(one)) rmSync(join(own, one), { recursive: true, force: true });
    this.mend(name, true);
  }
  remove(name: string): boolean {
    this.own(name);
    if (!existsSync(this.file(name))) return false;
    this.keepOld(name);
    rmSync(join(this.dir, name), { recursive: true, force: true });
    return true;
  }

  private keepOld(name: string, copy = false): string {
    const olds = `${this.dir}-old`;
    mkdirSync(olds, { recursive: true });
    let at = Date.now();
    while (existsSync(join(olds, `${name}@${at}`))) at += 1;
    const to = join(olds, `${name}@${at}`);
    if (copy) copyOwn(join(this.kept, name), to); else renameSync(join(this.kept, name), to);
    for (const one of readdirSync(olds).filter(one => one.slice(0, one.lastIndexOf("@")) === name).sort().slice(0, -OLD)) rmSync(join(olds, one), { recursive: true, force: true });
    return to;
  }
  private own(name: string): void { const plugin = this.plugin(name); if (plugin) throw new Refused(`“${name}”是插件带的，跟着插件走，改不了也删不掉。要自己的一份，换个名字存`); }
  private known(name: string) {
    this.file(name);
    const skill = readSkill(join(this.home(name), "SKILL.md"));
    if (!skill) throw new Refused(`没有“${name}”这个技能`);
    return skill;
  }
  private file(name: string): string {
    if (!NAME.test(name)) throw new Refused("技能名字只能用文字、数字、横线，64 个字以内");
    return join(this.kept, name, "SKILL.md");
  }
}
const copyOwn = (from: string, to: string) => cpSync(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, filter: path => path === from || !BUILT.includes(basename(path)) });
/** 那里该是一个普通目录。不是就换掉；返回换没换。 */
function place(to: string, was: Stats, now: Stats | undefined): boolean {
  if (now?.isDirectory()) { if ((now.mode & 0o700) !== 0o700) chmodSync(to, was.mode & 0o777); return false; }
  rmSync(to, { force: true }); mkdirSync(to);
  return true;
}
function same(from: string, was: Stats, to: string, now: Stats | undefined, careful: boolean): boolean {
  if (!now || was.isSymbolicLink() !== now.isSymbolicLink()) return false;
  if (was.isSymbolicLink()) return readlinkSync(from) === readlinkSync(to);
  if (!now.isFile() || was.size !== now.size || (was.mode & 0o777) !== (now.mode & 0o777)) return false;
  const touched = Math.abs(was.mtimeMs - now.mtimeMs) > 2;
  if (!touched && !careful) return true;
  if (!readFileSync(from).equals(readFileSync(to))) return false;
  if (touched) utimesSync(to, was.atime, was.mtime); // 只是碰了一下，下次不用再比内容
  return true;
}
export const inside = (dir: string, path: string) => path === dir || path.startsWith(dir + sep);
const clip = (text: string) => text.length > MOST_TEXT ? `${text.slice(0, MOST_TEXT)}\n……后面还有 ${text.length - MOST_TEXT} 个字，用命令接着看` : text;
