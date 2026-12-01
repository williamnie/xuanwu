/**
 * 上手第 1 步：读 Codex / Claude 以外的目录（例如 ~/Documents）必须先经用户同意。
 * authorizeFolder 记下授权后才扫描，且只看目录名和 .git 是否存在，不读文件内容。
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, normalize, sep } from "node:path";
import type { RunnerDatabase } from "../../db/database.ts";
import { cleanString } from "../../util/values.ts";
import { OnboardingError } from "./onboardingErrors.ts";
import { updateOnboardingState } from "./onboardingState.ts";
import { bt } from "../../i18n/text.ts";

const FOLDER_REPO_LIMIT = 50;

/** 用户同意后才调用：记下授权目录。目录必须存在，且不是下载、照片、iCloud 这类私人目录。 */
export function authorizeFolder(db: RunnerDatabase, rawDir: unknown, now = new Date()): string {
  const dir = expandHome(cleanString(rawDir));
  if (!dir || !isAbsolute(dir)) throw new OnboardingError(400, bt("b.pi.onboarding.onboardingFolders.1"));
  if (!isDirectory(dir)) throw new OnboardingError(400, bt("b.pi.onboarding.onboardingFolders.2", { dir }));
  if (privateFolder(dir)) throw new OnboardingError(400, bt("b.pi.onboarding.onboardingFolders.3"));
  updateOnboardingState(db, (state) => { if (!state.authorized_dirs.includes(dir)) state.authorized_dirs.push(dir); }, now);
  return dir;
}

/** 授权目录下两层以内带 .git 的子目录（跳过隐藏目录与 node_modules），只看目录名。 */
export function folderRepos(dir: string): string[] {
  const out: string[] = [];
  const visit = (path: string, depth: number) => {
    if (out.length >= FOLDER_REPO_LIMIT) return;
    let entries: string[];
    try { entries = readdirSync(path); } catch { return; }
    for (const entry of entries.sort()) {
      if (out.length >= FOLDER_REPO_LIMIT) return;
      if (entry.startsWith(".") || entry === "node_modules") continue;
      const child = join(path, entry);
      if (!isDirectory(child) || privateFolder(child)) continue;
      if (existsSync(join(child, ".git"))) out.push(child);
      else if (depth < 2) visit(child, depth + 1);
    }
  };
  if (isDirectory(dir)) visit(dir, 1);
  return out;
}

function expandHome(path: string): string {
  if (path === "~") return homedir();
  return normalize(path.startsWith("~/") ? join(homedir(), path.slice(2)) : path);
}

function privateFolder(path: string): boolean {
  const parts = path.split(sep).filter(Boolean);
  return ["Downloads", "Music", "Movies", "Pictures", "Library", "Mobile Documents"].some((part) => parts.includes(part))
    || parts.some((part) => part.includes("CloudDocs"));
}

export function isDirectory(path: string): boolean {
  try { return Boolean(path) && statSync(path).isDirectory(); } catch { return false; }
}
