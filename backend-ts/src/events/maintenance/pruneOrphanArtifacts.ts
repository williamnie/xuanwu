import type { Database } from "bun:sqlite";
import { lstatSync, readdirSync, realpathSync, rmdirSync, unlinkSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { issueLogArtifactPath } from "../../db/repositories/issueEventsArtifactRead.ts";
import { ISSUE_LOG_ARTIFACT_ROOT } from "../../db/repositories/issueEventsModel.ts";
import { referencedArtifactRefs } from "./pruneArtifacts.ts";

export type OrphanFileReport = { matched: number; bytes: number; deleted: number };
type FileRuleReport = { matched_rows: number; bytes: number; modified_rows: number };

export function pruneOrphanArtifactFiles(db: Database, dbPath: string, now: Date, apply: boolean,
  report: OrphanFileReport, rule: FileRuleReport): void {
  const root = resolve(dirname(dbPath), ISSUE_LOG_ARTIFACT_ROOT);
  const rootInfo = missingIsFine(() => lstatSync(root));
  if (!rootInfo?.isDirectory() || rootInfo.isSymbolicLink()) return;
  const actualRoot = realpathSync(root), prefix = `${actualRoot}${sep}`;
  const live = new Set<string>();
  for (const ref of referencedArtifactRefs(db)) {
    let path: string;
    try { path = issueLogArtifactPath({ path: dbPath }, ref); }
    catch { continue; } // Invalid references cannot identify an in-scope file.
    const actual = missingIsFine(() => realpathSync(path));
    if (actual?.startsWith(prefix)) live.add(actual);
  }
  const cutoff = now.getTime() - 3_600_000;
  function walk(directory: string): void {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const info = missingIsFine(() => lstatSync(path));
      if (!info || info.isSymbolicLink()) continue;
      const actual = missingIsFine(() => realpathSync(path));
      if (!actual?.startsWith(prefix)) continue;
      if (info.isDirectory()) {
        walk(path);
        // Core 先 mkdir 再写文件：刚建的空目录可能马上要用，只删超过一小时未变的空目录。
        if (apply && info.mtimeMs < cutoff) {
          try { rmdirSync(path); } catch (error) {
            if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
          }
        }
      } else if (info.isFile() && info.mtimeMs < cutoff && !live.has(actual)) {
        report.matched++; report.bytes += info.size;
        rule.matched_rows++; rule.bytes += info.size;
        if (apply) {
          // Recheck the file's identity/age after the traversal read; never unlink a replacement symlink.
          const current = missingIsFine(() => lstatSync(path));
          if (!current?.isFile() || current.ino !== info.ino || current.dev !== info.dev || current.mtimeMs >= cutoff) continue;
          if (!missingIsFine(() => realpathSync(path))?.startsWith(prefix)) continue;
          const deleted = missingIsFine(() => { unlinkSync(path); return true; });
          if (deleted) { report.deleted++; rule.modified_rows++; }
        }
      }
    }
  }
  walk(root);
}

function missingIsFine<T>(read: () => T): T | undefined {
  try { return read(); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}
