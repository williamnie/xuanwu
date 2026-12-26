import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import type { ImageContent } from "@earendil-works/pi-ai";
import { resizeImage } from "@earendil-works/pi-coding-agent";
import { DAY } from "./clock.ts";
import type { Store } from "./db.ts";
import { Refused } from "./turn.ts";

/** 主人发来的一张图或一个文件。path 是放进 agent 自己目录里的那一份，它拿命令处理的是这份，原件不会被动到。 */
export interface Attached { id: string; kind: "image" | "file"; name: string; mime: string; size: number; path?: string }
export const MAX_FILE = 50 * 1024 * 1024;
const MAX_COUNT = 10;
const ID = /^[0-9a-f-]{36}$/;
/** 能直接在页面里打开的只有图。别的一律当文件下载，网页文件也跑不起来。 */
const TYPES: Record<string, string> = { ".pdf": "application/pdf", ".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8", ".csv": "text/csv; charset=utf-8", ".json": "application/json", ".zip": "application/zip" };

/** 是不是图只看内容，不信名字。 */
export function imageType(bytes: Uint8Array): string | undefined {
  const head = Buffer.from(bytes.subarray(0, 12)).toString("latin1");
  return head.startsWith("\x89PNG\r\n\x1a\n") ? "image/png" : head.startsWith("\xff\xd8\xff") ? "image/jpeg" : /^GIF8[79]a/.test(head) ? "image/gif" : head.startsWith("RIFF") && head.slice(8) === "WEBP" ? "image/webp" : undefined;
}
/** 名字会出现在路径里，也会出现在程序写给模型的那一行里。 */
const cleanName = (name: string) => name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}/\\｜│（）]+/gu, "_").replace(/^[.\s_]+/, "").trim().slice(-100) || "没名字";

/** 一件一个目录：uploads/编号/file/原来的名字；图另存一份缩小过的 view 给模型看。目录就是账，不另外记表。 */
export class Attachments {
  constructor(private readonly dir: string, private readonly work: string, private readonly store: Store) {}

  async add(file: File): Promise<Attached> {
    if (!file.size) throw new Refused("文件是空的");
    if (file.size > MAX_FILE) throw new Refused(`一个文件最多 ${MAX_FILE / 1024 / 1024} MB`);
    this.sweep();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const id = crypto.randomUUID();
    const mime = imageType(bytes);
    const view = mime && await resizeImage(bytes, mime).catch(() => null);
    mkdirSync(join(this.dir, id, "file"), { recursive: true });
    if (view) writeFileSync(join(this.dir, id, "view.json"), JSON.stringify({ type: "image", data: view.data, mimeType: view.mimeType } satisfies ImageContent));
    writeFileSync(join(this.dir, id, "file", cleanName(file.name)), bytes, { flag: "wx" });
    return this.get(id)!;
  }

  get(id: string): Attached | undefined {
    const at = this.original(id);
    if (!at) return undefined;
    let mime: string | undefined;
    if (existsSync(join(this.dir, id, "view.json"))) {
      const head = Buffer.alloc(12), fd = openSync(at, "r");
      try { mime = imageType(head.subarray(0, readSync(fd, head))); } finally { closeSync(fd); }
    }
    const name = at.slice(at.lastIndexOf("/") + 1);
    return { id, kind: mime ? "image" : "file", name, mime: mime ?? TYPES[extname(name).toLowerCase()] ?? "application/octet-stream", size: statSync(at).size };
  }

  /** 这句话带的。有一个不对就整句不收。 */
  pick(ids: unknown): Attached[] {
    if (ids === undefined || ids === null) return [];
    if (!Array.isArray(ids) || ids.length > MAX_COUNT) throw new Refused(`一句话最多带 ${MAX_COUNT} 个附件`);
    return [...new Set(ids)].map(id => (typeof id === "string" ? this.get(id) : undefined) ?? (() => { throw new Refused("有个附件找不到了，重新发一次"); })());
  }

  /** Issue 插件可以拔掉，清理临时上传时仍要认得已建单的原图。 */
  keepForIssue(files: Attached[]): void {
    for (const file of files) {
      if (!this.original(file.id)) throw new Refused("找不到 Issue 图片，请重新上传");
      writeFileSync(join(this.dir, file.id, "issue"), "", { mode: 0o600 });
    }
  }

  /** 真发出去了，才往 agent 的目录里放一份。 */
  hand(files: Attached[]): Attached[] {
    const dir = join(this.work, "received");
    if (files.length) mkdirSync(dir, { recursive: true });
    return files.map(file => {
      const ext = extname(file.name);
      let path = join(dir, file.name);
      for (let n = 2; existsSync(path); n++) path = join(dir, `${file.name.slice(0, file.name.length - ext.length)}-${n}${ext}`);
      copyFileSync(this.original(file.id)!, path);
      return { ...file, path };
    });
  }

  images(files: Attached[]): ImageContent[] {
    return files.map(file => join(this.dir, file.id, "view.json")).filter(path => existsSync(path)).map(path => JSON.parse(readFileSync(path, "utf8")) as ImageContent);
  }

  response(id: string): Response | undefined {
    const file = this.get(id);
    if (!file) return undefined;
    return new Response(Bun.file(this.original(id)!), { headers: {
      "content-type": file.mime, "x-content-type-options": "nosniff", "cache-control": "private, max-age=86400",
      ...(file.kind === "image" ? {} : { "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}` }),
    } });
  }

  private original(id: string): string | undefined {
    if (!ID.test(id)) return undefined;
    const dir = join(this.dir, id, "file");
    const name = existsSync(dir) ? readdirSync(dir)[0] : undefined;
    return name && join(dir, name);
  }

  /** 传了没发出去的，放一天就清掉。 */
  private sweep(): void {
    if (!existsSync(this.dir)) return;
    for (const id of readdirSync(this.dir)) {
      const at = join(this.dir, id);
      if (!ID.test(id) || Date.now() - statSync(at).mtimeMs < DAY || existsSync(join(at, "issue")) || this.store.get("select 1 from conversation where instr(files, ?)>0", id)) continue;
      rmSync(at, { recursive: true, force: true });
    }
  }
}

const size = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
export const filesOf = (row: { files?: string | null }): Attached[] => JSON.parse(row.files || "[]") as Attached[];
export const fileLine = (file: Attached) => `附件：${file.path}（${file.kind === "image" ? "图片" : "文件"}，${size(file.size)}）`;
