/**
 * 手机发给玄武的附件（2026-11-28）。App 先 `POST /api/app/uploads` 拿到 upload id，
 * 再在 `POST /api/app/messages` 的 attachments 里按顺序带上；玄武那边用网页对话同一套 `attachment://` 引用。
 */
import type { RunnerDatabase } from "../db/database.ts";
import { getUpload, isImageUpload } from "../db/repositories/uploads.ts";
import { HttpError } from "../http/errors.ts";
import { MAX_PROMPT_ATTACHMENTS } from "../http/pi/piConversationImages.ts";
import type { AppAttachment } from "./appContract.ts";
import { bt } from "../i18n/text.ts";

type UploadLike = { id: string; original_name: string; mime_type: string; size_bytes: number };

export function appAttachmentView(upload: UploadLike): AppAttachment {
  return { id: upload.id, kind: isImageUpload(upload) ? "image" : "file", name: upload.original_name, mime: upload.mime_type, size: upload.size_bytes };
}

/** 校验并按顺序返回附件；重复的只留第一次。 */
export function resolveAppAttachments(db: RunnerDatabase, ids: string[] | undefined): AppAttachment[] {
  const unique = [...new Set((ids ?? []).map(id => id.trim()).filter(Boolean))];
  if (unique.length > MAX_PROMPT_ATTACHMENTS) throw new HttpError(400, bt("b.app.appMessageAttachments.1", { MAX_PROMPT_ATTACHMENTS }));
  return unique.map(id => {
    const upload = getUpload(db, id);
    if (!upload) throw new HttpError(400, bt("b.app.appMessageAttachments.2"));
    return appAttachmentView(upload);
  });
}

/** 交给玄武的这句话：附件引用在前（与网页对话的格式一致），原话在后。 */
export function appPromptWithAttachments(text: string, attachments: AppAttachment[]): string {
  const refs = attachments.map(item => item.kind === "image"
    ? `![${markdownLabel(item.name)}](attachment://${item.id})`
    : `[${markdownLabel(item.name)}](attachment://${item.id})`);
  return [...refs, text].filter(Boolean).join("\n\n");
}

export function saveAppMessageAttachments(db: RunnerDatabase, messageId: string, attachments: AppAttachment[]): void {
  attachments.forEach((item, position) => db.sqlite.run(
    "insert or replace into app_message_attachments (message_id, position, upload_id) values (?, ?, ?)", [messageId, position, item.id]));
}

export function listAppMessageAttachments(db: RunnerDatabase, messageIds: string[]): Map<string, AppAttachment[]> {
  const result = new Map<string, AppAttachment[]>();
  if (!messageIds.length) return result;
  const rows = db.sqlite.query<UploadLike & { message_id: string }, string[]>(`
    select a.message_id, u.id, u.original_name, u.mime_type, u.size_bytes
    from app_message_attachments a join uploads u on u.id = a.upload_id
    where a.message_id in (${messageIds.map(() => "?").join(",")}) order by a.message_id, a.position`).all(...messageIds);
  for (const row of rows) result.set(row.message_id, [...(result.get(row.message_id) ?? []), appAttachmentView(row)]);
  return result;
}

function markdownLabel(name: string): string {
  return name.replace(/[\\[\]]/g, "\\$&").replace(/\s+/g, " ").trim() || bt("b.app.appMessageAttachments.3");
}
