import { ensureWorkspaceAttachmentIgnore } from "./workspaceAttachmentIgnore.ts";
/**
 * 开工时预取附件（docs/design/personal-agent-experience.md 10.4）：issue 进入执行队列或开始执行时，
 * 把描述里附件清单勾选的那几个先由中心取进缓存，agent 用 `xuanwu attachment get` 取时就不用再等来源平台。
 * 取不到不影响开工；agent 用到时会再取一次。
 */
import { copyFileSync, existsSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { RunnerDatabase } from "../../db/database.ts";
import { normalizeAttachments } from "../../db/repositories/externalEventAttachments.ts";
import { isRemoteProjectCwd } from "../../nodes/projectLocation.ts";
import { attachmentsRoot, fetchEventAttachment, ISSUE_ATTACHMENT_HEADING, parseAttachmentRef, parseIssueAttachments, type AttachmentFetch } from "./attachments.ts";

const STARTED = new Set(["todo", "in_progress"]);
export const PREFETCH_INTERVAL_MS = 15_000;
const WORKSPACE_ATTACHMENT_DIR = ".xuanwu/attachments";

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

/** 返回取到的个数；issue 还没开工返回 -1（之后状态变了再看）。同时把取到的本地文件落盘到项目工作区 `.xuanwu/attachments/`。 */
export async function prefetchIssueAttachments(db: RunnerDatabase, options: { stateDir: string; fetch: AttachmentFetch }, issueId: number): Promise<number> {
  const issue = db.sqlite.query<{ status: string; description: string; project_id: string }, [number]>("select status, description, project_id from issues where id=?").get(issueId);
  if (!issue || !STARTED.has(issue.status)) return -1;
  const project = issue.project_id
    ? db.sqlite.query<{ cwd: string }, [string]>("select cwd from projects where id=?").get(issue.project_id)
    : null;
  const workspaceCwd = project?.cwd && !isRemoteProjectCwd(project.cwd) && existsSync(project.cwd) ? project.cwd : "";
  let fetched = 0;
  for (const item of parseIssueAttachments(issue.description)) {
    const ref = item.checked ? parseAttachmentRef(item.ref) : null;
    if (!ref) continue;
    try {
      const file = await fetchEventAttachment(db, options, ref.eventId, ref.index);
      if (workspaceCwd) copyAttachmentToWorkspace(file.path, file.name, ref.eventId, ref.index, workspaceCwd);
      fetched++;
    } catch {
      // 取不到不挡开工
    }
  }
  return fetched;
}

/** 开工前同步将中心已缓存的勾选附件落盘到项目工作区 `.xuanwu/attachments/`，避免 agent 再次通过 CLI 下载失败。 */
export function stageCachedIssueAttachmentsToWorkspace(
  db: RunnerDatabase,
  stateDir: string,
  description: string,
  workspaceCwd: string
): number {
  if (!stateDir || !workspaceCwd || isRemoteProjectCwd(workspaceCwd) || !existsSync(workspaceCwd)) return 0;
  const root = attachmentsRoot(stateDir);
  let staged = 0;
  for (const item of parseIssueAttachments(description)) {
    const ref = item.checked ? parseAttachmentRef(item.ref) : null;
    if (!ref) continue;
    const row = db.sqlite.query<{ attachments_json: string }, [number]>("select attachments_json from external_events where id=?").get(ref.eventId);
    if (!row) continue;
    try {
      const att = normalizeAttachments(JSON.parse(row.attachments_json))[ref.index];
      if (!att || !att.local_ref) continue;
      const cached = join(root, att.local_ref);
      if (!existsSync(cached) || !statSync(cached).isFile()) continue;
      copyAttachmentToWorkspace(cached, att.name || basename(cached), ref.eventId, ref.index, workspaceCwd);
      staged++;
    } catch {
      // 忽略单条损坏元数据
    }
  }
  return staged;
}

function copyAttachmentToWorkspace(srcPath: string, name: string, eventId: number, index: number, workspaceCwd: string): void {
  const dir = join(workspaceCwd, WORKSPACE_ATTACHMENT_DIR);
  ensureWorkspaceAttachmentIgnore(dir);
  const safe = basename(name.replace(/\\/g, "/")).replace(/[\u0000-\u001f]/g, "").slice(0, 120) || "attachment";
  const dest = join(dir, `${eventId}-${index}-${safe}`);
  if (!existsSync(dest)) copyFileSync(srcPath, dest);
}
