// knowledgeSkills*.test.ts 共用的构造数据：临时 state、假 home、demo 项目。
import { afterEach } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../db/database.ts";
import { getProject } from "../db/repositories/projects.ts";

export const skillMarkdown = (name: string, description = `Synthetic ${name} guidance for tests.`, body = "Read references/guide.md.") =>
  `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`;

export async function writeTree(base: string, files: Record<string, string | Uint8Array>) {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(base, path)), { recursive: true });
    await writeFile(join(base, path), content);
  }
}

/** 在测试文件顶层调用：afterEach 注册在调用方文件里（fixture 模块被多个文件共用，顶层 hook 只会挂在第一个文件上）。 */
export function useKnowledgeSkillFixture() {
  const roots: string[] = [];
  const databases: RunnerDatabase[] = [];
  afterEach(async () => {
    while (databases.length) databases.pop()!.close();
    while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
  });
  return async function fixture() {
    const root = await mkdtemp(join(tmpdir(), "xuanwu-knowledge-skills-")); roots.push(root);
    const stateDir = join(root, "state"), cwd = join(root, "project"), home = join(root, "fake-home");
    await mkdir(cwd, { recursive: true });
    await mkdir(home, { recursive: true });
    const db = await openDatabase({ stateDir }); databases.push(db);
    db.sqlite.run("insert into projects (id,name,cwd,created_at,updated_at) values (?,?,?,?,?)", ["demo", "Demo", cwd, "2026-01-01", "2026-01-01"]);
    return { root, stateDir, cwd, home, db, project: getProject(db, "demo")! };
  };
}
