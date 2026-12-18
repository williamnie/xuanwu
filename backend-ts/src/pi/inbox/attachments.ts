/**
 * 消息附件（docs/design/personal-agent-experience.md 10.4）：消息进来时只记元数据，用到时才由中心取。
 *
 * - 取法：附件的 remote_ref 原样交给来源插件的 media 命令（钉钉插件用 dws 下载），文件落在
 *   `<数据目录>/attachments/<事件 id>/<序号>/`，取到后把相对路径记回 attachments_json 的 local_ref，之后直接读缓存。
 * - 只有中心碰来源平台：code agent 要附件时经中心的接口拿（`xuanwu attachment get`），它所在节点不需要钉钉登录。
 */
import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { basename, extname, join, relative } from "node:path";
import type { RunnerDatabase } from "../../db/database.ts";
import { normalizeAttachments, type ExternalEventAttachment } from "../../db/repositories/externalEventAttachments.ts";
import { bt } from "../../i18n/text.ts";
import { readUserTimeZone } from "../contact/userSchedule.ts";
import { formatSourceTimestamp, issueSourceEventIds } from "./issueSourceText.ts";

export type AttachmentFetch = (source: string, ref: string, outDir: string) => Promise<{ ok: true; files: string[] } | { ok: false; error: string }>;
export type AttachmentFile = { path: string; name: string; mime: string; size: number; kind: string };
export type AttachmentView = { index: number; kind: string; name: string; cached: boolean; ref: string };

export class AttachmentError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export function attachmentsRoot(stateDir: string): string {
  return join(stateDir, "attachments");
}

/** 页面和 issue 里用的附件引用：`<事件 id>:<序号>`。 */
export function attachmentRef(eventId: number, index: number): string {
  return `${eventId}:${index}`;
}

export function parseAttachmentRef(value: string): { eventId: number; index: number } | null {
  const match = /^(\d{1,12}):(\d{1,2})$/.exec(value.trim());
  return match ? { eventId: Number(match[1]), index: Number(match[2]) } : null;
}

export function attachmentViews(eventId: number, attachments: ExternalEventAttachment[]): AttachmentView[] {
  return attachments.map((item, index) => ({
    index, kind: item.kind, name: item.name || defaultName(item.kind, index), cached: item.local_ref !== "", ref: attachmentRef(eventId, index)
  }));
}

/** 一页消息的附件元数据（消息页用），按事件 id 分组；没有附件的消息不出现。 */
export function eventAttachmentViews(db: RunnerDatabase, eventIds: number[]): Map<number, AttachmentView[]> {
  const result = new Map<number, AttachmentView[]>();
  if (eventIds.length === 0) return result;
  const rows = db.sqlite.query<{ id: number; attachments_json: string }, number[]>(
    `select id, attachments_json from external_events where id in (${eventIds.map(() => "?").join(",")}) and attachments_json not in ('', '[]')`
  ).all(...eventIds);
  for (const row of rows) {
    const views = attachmentViews(row.id, normalizeAttachments(safeJson(row.attachments_json)));
    if (views.length) result.set(row.id, views);
  }
  return result;
}

export const ISSUE_ATTACHMENT_HEADING = () => (bt("b.pi.inbox.attachments.1"));

/**
 * Pi 建 issue 时写进描述的附件清单（personal-agent-experience 10.4）。evidence_refs 里的 `external_event:<id>` 有附件时才有内容。
 * 每行带引用和取法；勾选的开工时由中心预取，没勾的 agent 用到再取。
 */
export function issueAttachmentSection(db: RunnerDatabase, evidenceRefs: string[]): string {
  const ids = issueSourceEventIds(db, evidenceRefs);
  const tz = readUserTimeZone(db);
  const lines: string[] = [];
  for (const [eventId, views] of eventAttachmentViews(db, ids)) {
    const who = db.sqlite.query<{ actor: string; occurred_at: string }, [number]>("select actor, occurred_at from external_events where id=?").get(eventId);
    for (const view of views) {
      // 不按大小设限：视频、压缩包也可能就是要处理的东西，全部默认勾选；不需要的在开始前取消勾选。
      const mark = "x";
      lines.push(bt("b.pi.inbox.attachments.3", { mark, name: view.name, value: who?.actor || bt("b.pi.inbox.attachments.2"), value2: who?.occurred_at ? formatSourceTimestamp(who.occurred_at, tz) : "", ref: view.ref }));
    }
  }
  if (lines.length === 0) return "";
  return [ISSUE_ATTACHMENT_HEADING(), bt("b.pi.inbox.attachments.4"), ...lines].join("\n");
}

/** 消息里有附件时，在 issue 描述末尾附上清单。 */
export function withIssueAttachmentList<T extends Record<string, unknown>>(db: RunnerDatabase, payload: T, evidenceRefs: string[]): T {
  const section = issueAttachmentSection(db, evidenceRefs);
  return section ? { ...payload, description: `${String(payload.description ?? "").trim()}\n\n${section}` } : payload;
}

/** 从 issue 描述里读回附件清单：返回勾选与否和引用。 */
export function parseIssueAttachments(description: string): Array<{ ref: string; checked: boolean }> {
  const start = description.indexOf(ISSUE_ATTACHMENT_HEADING());
  if (start < 0) return [];
  return [...description.slice(start).matchAll(/^- \[( |x)\] .*`xuanwu attachment get (\d+:\d+)`/gm)]
    .map((match) => ({ checked: match[1] === "x", ref: match[2]! }));
}

/** 同一个附件同时只取一次。 */
const inflight = new Map<string, Promise<AttachmentFile>>();

export function fetchEventAttachment(
  db: RunnerDatabase, options: { stateDir: string; fetch: AttachmentFetch }, eventId: number, index: number
): Promise<AttachmentFile> {
  const key = `${options.stateDir}|${eventId}:${index}`;
  const running = inflight.get(key);
  if (running) return running;
  const task = fetchInside(db, options, eventId, index).finally(() => inflight.delete(key));
  inflight.set(key, task);
  return task;
}

async function fetchInside(db: RunnerDatabase, options: { stateDir: string; fetch: AttachmentFetch }, eventId: number, index: number): Promise<AttachmentFile> {
  const row = db.sqlite.query<{ source: string; attachments_json: string }, [number]>("select source, attachments_json from external_events where id=?").get(eventId);
  if (!row) throw new AttachmentError(bt("b.pi.inbox.attachments.5"), 404);
  const attachments = normalizeAttachments(safeJson(row.attachments_json));
  const item = attachments[index];
  if (!item) throw new AttachmentError(bt("b.pi.inbox.attachments.6"), 404);
  const root = attachmentsRoot(options.stateDir);
  if (item.local_ref !== "") {
    const cached = join(root, item.local_ref);
    if (existsSync(cached) && statSync(cached).isFile()) return fileView(cached, item);
  }
  if (item.remote_ref === "") throw new AttachmentError(bt("b.pi.inbox.attachments.7"), 404);
  const outDir = join(root, String(eventId), String(index));
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const result = await options.fetch(row.source, item.remote_ref, outDir);
  if (!result.ok) throw new AttachmentError(bt("b.pi.inbox.attachments.8", { error: result.error }), 502);
  const picked = result.files[refIndex(item.remote_ref)] ?? result.files[0]!;
  const path = join(outDir, picked);
  const next = attachments.map((entry, position) => position === index
    ? { ...entry, local_ref: relative(root, path), name: entry.name || basename(path), mime_type: entry.mime_type || mimeFor(path) }
    : entry);
  db.sqlite.run("update external_events set attachments_json=? where id=?", [JSON.stringify(next), eventId]);
  return fileView(path, next[index]!);
}

/** 一条消息里有好几个附件时，插件一次下全部；ref 里的 index 说明这是第几个。 */
function refIndex(ref: string): number {
  try {
    const value = (JSON.parse(ref) as { index?: unknown }).index;
    return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
  } catch {
    return 0;
  }
}

function fileView(path: string, item: ExternalEventAttachment): AttachmentFile {
  return { path, name: item.name || basename(path), mime: item.mime_type || mimeFor(path), size: statSync(path).size, kind: item.kind };
}

const MIME: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".heic": "image/heic",
  ".mp4": "video/mp4", ".mov": "video/quicktime", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".amr": "audio/amr",
  ".pdf": "application/pdf", ".zip": "application/zip", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".txt": "text/plain", ".csv": "text/csv",
};

export function mimeFor(path: string): string {
  return MIME[extname(path).toLowerCase()] ?? "application/octet-stream";
}

function defaultName(kind: string, index: number): string {
  const label = { image: bt("b.pi.inbox.attachments.9"), video: bt("b.pi.inbox.attachments.10"), audio: bt("b.pi.inbox.attachments.11"), file: bt("b.pi.inbox.attachments.12") }[kind] ?? bt("b.pi.inbox.attachments.13");
  return `${label} ${index + 1}`;
}

function safeJson(text: string): unknown {
  try { return JSON.parse(text || "[]"); } catch { return []; }
}
