import type { RunnerDatabase } from "../../db/database.ts";
import { deletePiMemoryItem } from "../../db/repositories/pi/memoryItems.ts";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export function queueProjectMemoryReviews(db: RunnerDatabase, now = new Date()): number {
  const dueBefore = new Date(now.getTime() - WEEK_MS).toISOString();
  return Number(db.sqlite.run(`
    insert into pi_memory_project_reviews(project_id, queued_at)
    select p.id, ? from projects p where exists (
      select 1 from pi_memory_items m where m.scope = 'project' and m.scope_id = p.id
    )
    on conflict(project_id) do update set queued_at = excluded.queued_at, completed_at = ''
      where completed_at <> '' and completed_at <= ?
  `, [now.toISOString(), dueBefore]).changes);
}

/** 默认规则只清理可证明过期或完全重复的项目事实。 */
export function runProjectMemoryReview(db: RunnerDatabase, now = new Date()): boolean {
  return db.transaction(() => {
    const review = db.sqlite.query<{ project_id: string }, []>(`
      select project_id from pi_memory_project_reviews where completed_at = ''
      order by queued_at, project_id limit 1
    `).get();
    if (!review) return false;
    const rows = db.sqlite.query<{ id: string; kind: string; content: string; expires_at: string }, [string]>(`
      select id, kind, content, expires_at from pi_memory_items
      where scope = 'project' and scope_id = ? and pinned = 0 and managed_by = ''
        and authority in ('source_inferred', 'evidence_backed', 'advisory') and disabled = 0
      order by updated_at desc, id
    `).all(review.project_id);
    const seen = new Set<string>();
    for (const row of rows) {
      const key = JSON.stringify([row.kind, row.content.trim(), row.expires_at]);
      if (seen.has(key) || (row.expires_at && Date.parse(row.expires_at) <= now.getTime())) deletePiMemoryItem(db, row.id);
      else seen.add(key);
    }
    db.sqlite.run("update pi_memory_project_reviews set completed_at = ? where project_id = ?", [now.toISOString(), review.project_id]);
    return true;
  }).immediate();
}
