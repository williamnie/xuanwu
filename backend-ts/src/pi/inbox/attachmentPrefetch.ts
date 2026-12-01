/**
 * 开工时预取附件（docs/design/personal-agent-experience.md 10.4）：issue 进入执行队列或开始执行时，
 * 把描述里附件清单勾选的那几个先由中心取进缓存，agent 用 `xuanwu attachment get` 取时就不用再等来源平台。
 * 取不到不影响开工；agent 用到时会再取一次。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { fetchEventAttachment, ISSUE_ATTACHMENT_HEADING, parseAttachmentRef, parseIssueAttachments, type AttachmentFetch } from "./attachments.ts";

const STARTED = new Set(["todo", "in_progress"]);
export const PREFETCH_INTERVAL_MS = 60_000;

/** 每分钟看一次最近一天里开工、描述带附件清单的 issue；每个 issue 只预取一轮。返回停止函数。 */
export function attachAttachmentPrefetch(input: { database: RunnerDatabase; stateDir?: string; fetch: AttachmentFetch; intervalMs?: number }): () => void {
  if (!input.stateDir) return () => {};
  const options = { stateDir: input.stateDir, fetch: input.fetch };
  const done = new Set<number>();
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const since = new Date(Date.now() - 86_400_000).toISOString();
      const rows = input.database.sqlite.query<{ id: number }, [string, string]>(
        "select id from issues where status in ('todo','in_progress') and instr(description, ?) > 0 and updated_at > ? order by id desc limit 20"
      ).all(ISSUE_ATTACHMENT_HEADING(), since);
      for (const row of rows) {
        if (done.has(row.id)) continue;
        if (await prefetchIssueAttachments(input.database, options, row.id) >= 0) done.add(row.id);
      }
    } catch {
      // 下一轮再看
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), input.intervalMs ?? PREFETCH_INTERVAL_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

/** 返回取到的个数；issue 还没开工返回 -1（之后状态变了再看）。 */
export async function prefetchIssueAttachments(db: RunnerDatabase, options: { stateDir: string; fetch: AttachmentFetch }, issueId: number): Promise<number> {
  const issue = db.sqlite.query<{ status: string; description: string }, [number]>("select status, description from issues where id=?").get(issueId);
  if (!issue || !STARTED.has(issue.status)) return -1;
  let fetched = 0;
  for (const item of parseIssueAttachments(issue.description)) {
    const ref = item.checked ? parseAttachmentRef(item.ref) : null;
    if (!ref) continue;
    try {
      await fetchEventAttachment(db, options, ref.eventId, ref.index);
      fetched++;
    } catch {
      // 取不到不挡开工
    }
  }
  return fetched;
}
