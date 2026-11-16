import type { RunnerDatabase } from "../../db/database.ts";
import { memoryImportContentHash, memoryImportSecretReason } from "./memoryImportSafety.ts";
import type { MemoryImportSourceResult } from "./memoryImportSources.ts";

export type MachineMemorySources = { machine: string; sources: MemoryImportSourceResult[]; complete: boolean };

/** 一次事务合并所有机器。失败或截断的机器不清理旧候选，重复内容保留首次扫描的机器与出处。 */
export function storeMemoryImportScan(db: RunnerDatabase, batches: MachineMemorySources[], now = new Date()): void {
  db.transaction(() => {
    const touched = new Set<number>();
    for (const batch of batches) {
      for (const source of batch.sources) {
        for (const item of source.items) {
          const hash = memoryImportContentHash(item.content);
          const existing = db.sqlite.query<{ id: number; machine: string; file: string }, [string, string]>(
            "select id, machine, file from pi_memory_import_candidates where origin=? and content_hash=?"
          ).get(source.origin, hash);
          if (existing) {
            db.sqlite.run("update pi_memory_import_candidates set scanned_at=? where id=?", [now.toISOString(), existing.id]);
            if (existing.machine === batch.machine && existing.file === item.file && !touched.has(existing.id)) {
              db.sqlite.run("update pi_memory_import_candidates set section=?, suggested_kind=?, project_hint=? where id=? and status<>'imported'",
                [item.section, item.kind, item.project, existing.id]);
            }
            touched.add(existing.id);
            continue;
          }
          const reason = memoryImportSecretReason(item.content);
          const result = db.sqlite.run(`insert into pi_memory_import_candidates
            (machine, origin, file, section, content_hash, content, suggested_kind, project_hint, status, block_reason, scanned_at)
            values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [batch.machine, source.origin, item.file, item.section, hash, item.content, item.kind, item.project,
            reason ? "blocked" : "new", reason, now.toISOString()]);
          touched.add(Number(result.lastInsertRowid));
        }
      }
    }
    const complete = batches.filter(batch => batch.complete).map(batch => batch.machine);
    db.sqlite.run(`delete from pi_memory_import_candidates where status in ('new','blocked')
      and machine in (select value from json_each(?)) and id not in (select value from json_each(?))`,
    [JSON.stringify(complete), JSON.stringify([...touched])]);
  }).immediate();
}
