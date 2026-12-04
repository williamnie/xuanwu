/**
 * ADR-XW-0103 §8.2：每晚导入之后整理导入的笔记。
 * - 能对上项目的归到项目（新注册的项目也会补上）；对不上的留在全局，只能用查询工具查到；
 * - 源文件里已经没有的停用，以后又出现再启用。历史任务总结不算：它们本来就会被 Codex 轮换掉。
 * 不删除任何一条；改范围前都在 global，按来源就能还原。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { updatePiMemoryItem, getPiMemoryItem } from "../../db/repositories/pi.ts";
import { recordMemoryHistory } from "../../db/repositories/pi/memoryHistory.ts";
import { AGENT_IMPORT_SOURCE } from "./memoryPolicy.ts";
import { matchImportProject } from "./memoryImport.ts";

export const SOURCE_GONE = "source_gone";

export function assignImportedProjects(db: RunnerDatabase, now: Date): number {
  const rows = db.sqlite.query<{ id: string; memory_key: string; machine: string; project_hint: string }, []>(`
    select m.id, m.memory_key, c.machine, c.project_hint from pi_memory_items m
    join pi_memory_import_candidates c on c.id=cast(m.source_id as integer)
    where m.source_type='${AGENT_IMPORT_SOURCE}' and m.scope='global' and m.disabled=0 and c.project_hint<>''`).all();
  let moved = 0;
  db.transaction(() => {
    const projects = new Map<string, string>();
    for (const row of rows) {
      const hint = `${row.machine}\n${row.project_hint}`;
      if (!projects.has(hint)) projects.set(hint, matchImportProject(db, row.project_hint, row.machine)?.id ?? "");
      const project = projects.get(hint)!;
      if (!project) continue;
      const taken = db.sqlite.query("select 1 from pi_memory_items where scope='project' and scope_id=? and memory_key=?").get(project, row.memory_key);
      if (taken) continue;
      // 记忆的身份对外不可改；这里只补全当初导入时就该有的归属，updated_at 不动，不影响新旧排序。
      db.sqlite.run("update pi_memory_items set scope='project', scope_id=?, revision=revision+1 where id=?", [project, row.id]);
      recordMemoryHistory(db, { ...getPiMemoryItem(db, row.id)!, updated_at: now.toISOString() }, "edit", { reason: "import_project_matched" });
      moved++;
    }
  }).immediate();
  return moved;
}

/** 只处理这次完整扫过、而且确实读到内容的机器和工具；读不到时宁可不动。 */
export function syncImportedSources(db: RunnerDatabase, machines: string[], scanStartedAt: Date): { gone: number; restored: number } {
  const since = scanStartedAt.toISOString();
  const rows = db.sqlite.query<{ id: string; disabled: number; present: number; scanned: number; reason: string | null }, [string, string, string]>(`
    select m.id, m.disabled,
      max(c.scanned_at>=?) as present,
      min(c.machine in (select value from json_each(?)) and exists(
        select 1 from pi_memory_import_candidates s where s.machine=c.machine and s.origin=c.origin and s.scanned_at>=?)) as scanned,
      (select json_extract(h.correction_json,'$.reason') from pi_memory_history h where h.memory_id=m.id order by h.revision desc, h.rowid desc limit 1) as reason
    from pi_memory_items m join pi_memory_import_candidates c on c.memory_id=m.id
    where m.source_type='${AGENT_IMPORT_SOURCE}' and c.file not like '%/rollout_summaries/%'
    group by m.id`).all(since, JSON.stringify(machines), since);
  const result = { gone: 0, restored: 0 };
  db.transaction(() => {
    for (const row of rows) {
      if (!row.present && row.scanned && !row.disabled) {
        updatePiMemoryItem(db, row.id, { disabled: 1 }, { historyReason: SOURCE_GONE });
        result.gone++;
      } else if (row.present && row.disabled && row.reason === SOURCE_GONE) {
        updatePiMemoryItem(db, row.id, { disabled: 0 }, { historyReason: "source_back" });
        result.restored++;
      }
    }
  }).immediate();
  return result;
}
