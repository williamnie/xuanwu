import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { Refused } from "./turn.ts";

export interface Skill { name: string; when: string }

/** 技能：一个目录一份 SKILL.md，跟别处通用的写法一样，现成的放进来也能用。只是一段做法，里面对外的动作照样过关口。 */
export class Skills {
  constructor(private readonly dir: string) {}

  list(): Skill[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort().flatMap(name => {
      const when = this.read(name)?.when;
      return when ? [{ name, when }] : [];
    });
  }
  steps(name: string): string {
    const skill = this.read(name);
    if (!skill) throw new Refused(`没有“${name}”这个技能`);
    return skill.steps;
  }
  save(name: string, when: string, steps: string): void {
    const file = this.file(name);
    mkdirSync(join(this.dir, name), { recursive: true });
    writeFileSync(file, `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(when.replace(/\s+/g, " ").trim())}\n---\n\n${steps.trim()}\n`);
  }
  remove(name: string): boolean {
    if (!existsSync(this.file(name))) return false;
    rmSync(join(this.dir, name), { recursive: true });
    return true;
  }

  private file(name: string): string {
    if (!/^[\p{L}\p{N}_-]{1,40}$/u.test(name)) throw new Refused("技能名字只能用文字、数字、横线，40 个字以内");
    return join(this.dir, name, "SKILL.md");
  }
  private read(name: string): { when: string; steps: string } | undefined {
    try {
      const { frontmatter, body } = parseFrontmatter(readFileSync(this.file(name), "utf8"));
      return typeof frontmatter.description === "string" ? { when: frontmatter.description.slice(0, 300), steps: body.trim() } : undefined;
    } catch { return undefined; } // 写坏的那一个不认，别的照用
  }
}
