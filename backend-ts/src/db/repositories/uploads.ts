import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import type { RunnerDatabase } from "../database.ts";
import { issueTimestamp } from "./issueCreate.ts";
import { ProjectNotFoundError } from "./projects.ts";
import { bt } from "../../i18n/text.ts";

type Upload = {
  created_at: string; id: string; mime_type: string; original_name: string;
  sha256: string; size_bytes: number; storage_path: string; url: string;
};

type UploadRow = Omit<Upload, "url">;

const MAX_IMAGE_BYTES = 10 << 20;
const MAX_FILE_BYTES = 20 << 20;
const IMAGE_MIMES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
/** 扩展名到 MIME：浏览器常给空 type 的文本类文件，靠扩展名补上，供内联判断和下载。 */
const EXT_MIMES: Record<string, string> = {
  ".txt": "text/plain", ".md": "text/markdown", ".csv": "text/csv", ".tsv": "text/tab-separated-values", ".log": "text/plain",
  ".json": "application/json", ".yaml": "application/yaml", ".yml": "application/yaml", ".xml": "application/xml",
  ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".ts": "text/plain", ".pdf": "application/pdf",
  ".zip": "application/zip", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
};

export async function createImageUpload(db: RunnerDatabase, stateDir: string, file: File): Promise<Upload> {
  const data = Buffer.from(await file.arrayBuffer());
  if (data.byteLength > MAX_IMAGE_BYTES) throw new Error(bt("b.db.repositories.uploads.1"));
  const mime = detectImage(data, file.name, file.type);
  return storeUpload(db, stateDir, data, safeOriginalName(file.name, "image"), mime, "images", imageExt(mime));
}

/**
 * 对话附件（2026-11-28）：图片按原规则校验；其他文件最多 20MB，原样保存，交给玄武时按文本内联或只给元数据。
 * 浏览器能识别成图片的一律走图片，避免同一张截图因为扩展名不同被当成文件。
 */
export async function createAttachmentUpload(db: RunnerDatabase, stateDir: string, file: File): Promise<Upload> {
  const data = Buffer.from(await file.arrayBuffer());
  if (magicMime(data)) {
    return createImageUpload(db, stateDir, file);
  }
  if (data.byteLength === 0) throw new Error(bt("b.db.repositories.uploads.2"));
  if (data.byteLength > MAX_FILE_BYTES) throw new Error(bt("b.db.repositories.uploads.3"));
  const name = safeOriginalName(file.name, "file");
  const ext = extname(name).toLowerCase();
  const mime = fileMime(cleanMime(file.type), ext);
  return storeUpload(db, stateDir, data, name, mime, "files", /^\.[a-z0-9]{1,10}$/.test(ext) ? ext : "");
}

export function isImageUpload(upload: Pick<Upload, "mime_type">): boolean {
  return IMAGE_MIMES.includes(upload.mime_type);
}

function storeUpload(db: RunnerDatabase, stateDir: string, data: Buffer, name: string, mime: string, folder: string, ext: string): Upload {
  const id = `upload_${crypto.randomUUID().replaceAll("-", "")}`;
  const path = uploadPath(stateDir, folder, id, ext);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
  const timestamp = issueTimestamp();
  const sha256 = createHash("sha256").update(data).digest("hex");
  db.sqlite.run(`insert into uploads
    (id, original_name, mime_type, size_bytes, sha256, storage_path, created_at) values (?, ?, ?, ?, ?, ?, ?)`,
    [id, name, mime, data.byteLength, sha256, path, timestamp]);
  return mustGetUpload(db, id);
}

export function getUpload(db: RunnerDatabase, id: string): Upload | null {
  const row = db.sqlite.query<UploadRow, [string]>(`select id, original_name, mime_type,
    size_bytes, sha256, storage_path, created_at from uploads where id=?`).get(id.trim());
  return row ? mapUploadRow(row) : null;
}

export function mustGetUpload(db: RunnerDatabase, id: string): Upload {
  const upload = getUpload(db, id);
  if (!upload) throw new ProjectNotFoundError();
  return upload;
}

function detectImage(data: Buffer, filename: string, fallbackType: string): string {
  const ext = extname(filename).toLowerCase();
  const type = magicMime(data) || (ext === ".webp" ? "image/webp" : cleanMime(fallbackType));
  if (!IMAGE_MIMES.includes(type)) throw new Error(bt("b.db.repositories.uploads.4"));
  return type;
}

function magicMime(data: Buffer): string {
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (data[0] === 0xff && data[1] === 0xd8) return "image/jpeg";
  if (data.subarray(0, 6).toString() === "GIF87a" || data.subarray(0, 6).toString() === "GIF89a") return "image/gif";
  if (data.subarray(0, 4).toString() === "RIFF" && data.subarray(8, 12).toString() === "WEBP") return "image/webp";
  return "";
}

function imageExt(mime: string): string { return mime === "image/png" ? ".png" : mime === "image/jpeg" ? ".jpg" : mime === "image/gif" ? ".gif" : ".webp"; }
function uploadPath(stateDir: string, folder: string, id: string, ext: string): string { const now = new Date(); return join(stateDir, "uploads", folder, String(now.getUTCFullYear()), String(now.getUTCMonth() + 1).padStart(2, "0"), `${id}${ext}`); }
function safeOriginalName(name: string, fallback: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = basename(name.replaceAll("\\", "/")).replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200);
  return clean === "" || clean === "." || clean === ".." || clean === "/" ? fallback : clean;
}
function fileMime(type: string, ext: string): string {
  if (type && type !== "application/octet-stream" && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(type)) return type;
  return EXT_MIMES[ext] ?? "application/octet-stream";
}
function cleanMime(value: string): string { return value.split(";")[0]?.trim().toLowerCase() ?? ""; }
function mapUploadRow(row: UploadRow): Upload { return { ...row, url: `/api/uploads/${row.id}/content` }; }

/**
 * 读附件内容时的响应头。图片照常内联显示；其他文件一律当下载，并关掉类型嗅探，
 * 避免上传的 html / svg / js 在 hub 的同源页面里被执行。
 */
export function uploadContentHeaders(upload: Pick<Upload, "mime_type" | "original_name">): Record<string, string> {
  if (isImageUpload(upload)) return { "content-type": upload.mime_type, "x-content-type-options": "nosniff", "cache-control": "private, max-age=86400" };
  const active = /^(text\/html|image\/svg|application\/(xhtml|javascript|xml)|text\/(javascript|xml))/.test(upload.mime_type);
  return {
    "content-type": active ? "application/octet-stream" : upload.mime_type,
    "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(upload.original_name)}`,
    "x-content-type-options": "nosniff",
    "cache-control": "private, max-age=86400"
  };
}
