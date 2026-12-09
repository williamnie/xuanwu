import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** 工作区附件必须先被 Git 忽略，再写入文件。 */
export function ensureWorkspaceAttachmentIgnore(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, ".gitignore");
  let existing = "";
  try { existing = readFileSync(path, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (existing.trimEnd().split(/\r?\n/).at(-1) !== "*") {
    writeFileSync(path, existing ? `${existing.trimEnd()}\n*\n` : "*\n");
  }
}
