import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { Refused } from "./turn.ts";

export interface Skill { name: string; when: string }
export interface SkillAbout extends Skill { dir: string; /** SKILL.md 全文，连开头那段设置。 */ text: string; files: string[]; from?: string; commit?: string; at?: number; /** 停用了，它看不到。 */ off?: boolean }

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

/** 技能：一个目录，里面一份 SKILL.md，还可以有脚本、例子、参考，跟别处通用的写法一样。里面对外的动作照样过关口。 */
export class Skills {
  constructor(readonly dir: string) {}

  /** 会的技能。all 连停用的也算。 */
  list(all = false): Skill[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir, { withFileTypes: true }).filter(entry => entry.isDirectory() && NAME.test(entry.name)).map(entry => entry.name).sort().flatMap(name => {
      const when = readSkill(this.file(name))?.when;
      return when && (all || !this.origin(name).off) ? [{ name, when }] : [];
    });
  }
  steps(name: string): string { return this.known(name).steps; }
  about(name: string): SkillAbout {
    const { when, text } = this.known(name), dir = join(this.dir, name);
    return { name, when, dir, text, files: filesIn(dir), ...this.origin(name) };
  }
  setOn(name: string, on: boolean): void { this.known(name); writeFileSync(join(this.dir, name, ORIGIN), JSON.stringify({ ...this.origin(name), off: on ? undefined : true })); }
  private origin(name: string): Pick<SkillAbout, "from" | "commit" | "at" | "off"> { try { return JSON.parse(readFileSync(join(this.dir, name, ORIGIN), "utf8")) as SkillAbout; } catch { return {}; } } // 主人教的，没有来处
  /** 给它看的一整份：说明全文、放在哪、有哪些文件。 */
  show(name: string): string {
    const { dir, text, files, from } = this.about(name);
    return [`技能“${name}”在 ${dir}${from ? `，从 ${from} 装的` : ""}。跑它的脚本用 run_command，skill 填 ${name}；看里面别的文件，再调 use_skill 带上 file`,
      `里面的文件：\n${files.slice(0, MOST_FILES).map(file => `- ${file}`).join("\n")}${files.length > MOST_FILES ? `\n……还有 ${files.length - MOST_FILES} 个` : ""}`,
      `SKILL.md 全文：\n${clip(text)}`].join("\n\n");
  }
  /** 技能里的一个文件。 */
  read(name: string, file: string): string {
    this.known(name);
    const dir = realpathSync(join(this.dir, name)), at = resolve(dir, file);
    if (!existsSync(at) || !inside(dir, realpathSync(at))) throw new Refused(`“${name}”里没有 ${file}`);
    if (statSync(at).isDirectory()) return filesIn(dir, file).join("\n") || "空目录";
    const bytes = readFileSync(at);
    if (bytes.subarray(0, 8000).includes(0)) throw new Refused(`${file} 不是文字文件，在 ${at}，用命令处理`);
    return clip(bytes.toString("utf8")) || "（空文件）";
  }
  /** 主人教的。只换写到的文件，别的留着。 */
  save(name: string, when: string, steps: string, files: Array<{ path: string; text: string }> = []): void {
    const dir = join(this.dir, name);
    this.file(name);
    for (const { path } of files) if (!inside(dir, resolve(dir, path)) || path.split(/[\\/]/).includes("..") || resolve(dir, path) === join(dir, "SKILL.md")) throw new Refused(`文件路径不对：${path}。写技能目录里的相对路径，SKILL.md 用 steps 写`);
    if (existsSync(dir)) this.keepOld(name, true);
    for (const { path, text } of [{ path: "SKILL.md", text: `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(when.replace(/\s+/g, " ").trim())}\n---\n\n${steps.trim()}\n` }, ...files]) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
      if (text.startsWith("#!")) chmodSync(join(dir, path), 0o755);
    }
  }
  /** 把一个准备好的目录换上来，原来的留底。返回旧的在哪。 */
  adopt(from: string, name: string, origin: { from: string; commit?: string; at: number }): string | undefined {
    this.file(name);
    writeFileSync(join(from, ORIGIN), JSON.stringify(origin));
    mkdirSync(this.dir, { recursive: true });
    const old = existsSync(join(this.dir, name)) ? this.keepOld(name) : undefined;
    try { renameSync(from, join(this.dir, name)); } catch (error) { if (old) renameSync(old, join(this.dir, name)); throw error; }
    return old;
  }
  remove(name: string): boolean {
    if (!existsSync(this.file(name))) return false;
    this.keepOld(name);
    return true;
  }

  private keepOld(name: string, copy = false): string {
    const olds = `${this.dir}-old`, to = join(olds, `${name}@${Date.now()}`);
    mkdirSync(olds, { recursive: true });
    if (copy) cpSync(join(this.dir, name), to, { recursive: true, verbatimSymlinks: true, filter: path => !BUILT.includes(basename(path)) }); else renameSync(join(this.dir, name), to);
    for (const one of readdirSync(olds).filter(one => one.slice(0, one.lastIndexOf("@")) === name).sort().slice(0, -OLD)) rmSync(join(olds, one), { recursive: true, force: true });
    return to;
  }
  private known(name: string) {
    const skill = readSkill(this.file(name));
    if (!skill) throw new Refused(`没有“${name}”这个技能`);
    return skill;
  }
  private file(name: string): string {
    if (!NAME.test(name)) throw new Refused("技能名字只能用文字、数字、横线，64 个字以内");
    return join(this.dir, name, "SKILL.md");
  }
}
export const inside = (dir: string, path: string) => path === dir || path.startsWith(dir + sep);
const clip = (text: string) => text.length > MOST_TEXT ? `${text.slice(0, MOST_TEXT)}\n……后面还有 ${text.length - MOST_TEXT} 个字，用命令接着看` : text;
