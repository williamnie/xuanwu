import type { Database } from "bun:sqlite";
import { existsSync, realpathSync, unlinkSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { issueLogArtifactPath, issueLogArtifactRef } from "../../db/repositories/issueEventsArtifactRead.ts";

type ArtifactStats = { deleted: number; missing: number; skipped: number };
export function collectArtifacts(payloads: string[], refs: Set<string>, stats: ArtifactStats): void {
  for (const payload of payloads) {
    try {
      const marker = JSON.parse(payload)?.issue_log_artifact;
      if (!marker) continue;
      const artifact = issueLogArtifactRef(payload);
      if (artifact) refs.add(artifact.ref);
      else stats.skipped++;
    } catch { stats.skipped++; }
  }
}

export function removeArtifacts(db: Database, dbPath: string, refs: Set<string>, stats: ArtifactStats): void {
  if (!refs.size) return;
  // One scan after all R1 batches commit, rather than one scan per deleted file.
  const live = referencedArtifactRefs(db, () => { stats.skipped++; });
  for (const ref of refs) {
    if (live.has(ref)) { stats.skipped++; continue; }
    try {
      const file = issueLogArtifactPath({ path: dbPath }, ref);
      if (!existsSync(file)) { stats.missing++; continue; }
      const root = realpathSync(resolve(dirname(dbPath), "artifacts"));
      if (!realpathSync(file).startsWith(`${root}${sep}`)) { stats.skipped++; continue; }
      unlinkSync(file);
      stats.deleted++;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") stats.missing++;
      else throw error;
    }
  }
}

export function referencedArtifactRefs(db: Database, onInvalid?: () => void): Set<string> {
  const live = new Set<string>();
  for (const row of db.query<{ payload: string }, []>(
    `select payload from issue_events where payload like '%"issue_log_artifact"%'`).iterate()) {
    try {
      const ref = JSON.parse(row.payload)?.issue_log_artifact?.ref;
      if (typeof ref === "string") live.add(ref);
    } catch { onInvalid?.(); }
  }
  return live;
}
