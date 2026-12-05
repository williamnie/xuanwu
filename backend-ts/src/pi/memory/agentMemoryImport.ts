import type { RunnerDatabase } from "../../db/database.ts";
import { rememberPiMemoryItem } from "../../db/repositories/pi.ts";
import { PiMemoryWriteError } from "../../db/repositories/pi/memoryHistory.ts";
import { getMemoryImportCandidate } from "./memoryImport.ts";
import { memoryImportContentHash, memoryImportSecretReason } from "./memoryImportSafety.ts";
import { AGENT_IMPORT_KIND, AGENT_IMPORT_SOURCE, reusableMemoryRejection } from "./memoryPolicy.ts";

/** 候选状态与写入原子提交；原分类、文件、机器仍在候选表，由 source_id 回溯。 */
export function importAgentMemory(db: RunnerDatabase, id: number, now: Date): boolean {
  return db.transaction(() => {
    const candidate = getMemoryImportCandidate(db, id);
    if (!candidate || candidate.status !== "new" || memoryImportSecretReason(candidate.content)) return false;
    // 跨工具、机器和文件使用同一正文 key；候选本身仍保留原始来源。
    const key = `agent.${memoryImportContentHash(candidate.content)}`;
    const rejection = reusableMemoryRejection({ authority: "source_inferred", kind: AGENT_IMPORT_KIND,
      source: AGENT_IMPORT_SOURCE, scope: "global", confidence: "medium", memoryKey: key, content: candidate.content });
    if (rejection) return false;
    const prior = db.sqlite.query<{ memory_id: string }, [string]>(
      "select memory_id from pi_memory_import_candidates where content_hash=? and status='imported' and memory_id<>'' limit 1"
    ).get(candidate.content_hash);
    if (prior) {
      // imported 是永久处理记录；对应记忆被遗忘时也不能从另一个工具复活。
      db.sqlite.run("update pi_memory_import_candidates set status='imported', memory_id=? where id=?", [prior.memory_id, id]);
      return false;
    }
    // 归到项目以后范围会变，按正文 key 找，不按范围找。
    const existing = db.sqlite.query<{ id: string }, [string]>(
      `select id from pi_memory_items where memory_key=? and source_type='${AGENT_IMPORT_SOURCE}' limit 1`).get(key);
    const item = existing ?? rememberPiMemoryItem(db, {
      id: crypto.randomUUID(), scope: "global", scope_id: "", memory_key: key,
      kind: AGENT_IMPORT_KIND, memory_type: "project", content: candidate.content, layer: "long_term", confidence: "medium",
      authority: "source_inferred", authorized_by: "", authorized_at: "",
      source_type: AGENT_IMPORT_SOURCE, source_id: String(candidate.id),
      citation_type: "file", citation_id: candidate.file,
      citation_label: `${candidate.machine_name} · ${candidate.origin === "codex" ? "Codex" : "Claude"}`
    }, { now });
    db.sqlite.run("update pi_memory_import_candidates set status='imported', memory_id=? where id=? and status='new'", [item.id, id]);
    return !existing;
  }).immediate();
}

export function tryImportAgentMemory(db: RunnerDatabase, id: number, now: Date): boolean {
  try { return importAgentMemory(db, id, now); }
  catch (error) {
    // 被遗忘 / 否决的正文不可重新启用；其他数据库错误必须让调度器记失败。
    if (error instanceof PiMemoryWriteError) return false;
    throw error;
  }
}
