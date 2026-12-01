/**
 * 消息附件接口（docs/design/personal-agent-experience.md 10.4）。
 *
 * | GET /api/pi/inbox/attachments/:ref    ref = `<事件 id>:<序号>`；没缓存时由中心经来源插件取一次，然后返回文件 |
 *
 * 查询参数 `download=1` 时按附件下载（Content-Disposition: attachment），否则可直接在页面里显示。
 * 网页、`xuanwu attachment get` 和 code agent 都走这里；agent 所在节点不需要钉钉登录。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { AttachmentError, fetchEventAttachment, parseAttachmentRef, type AttachmentFetch } from "../../pi/inbox/attachments.ts";
import { HttpError } from "../errors.ts";
import type { Router } from "../router.ts";
import { bt } from "../../i18n/text.ts";

export function registerInboxAttachmentRoutes(
  router: Router, context: { database: RunnerDatabase; stateDir?: string; fetch: AttachmentFetch }
): void {
  router.get("/api/pi/inbox/attachments/:ref", async (request) => {
    const url = new URL(request.url);
    const ref = parseAttachmentRef(decodeURIComponent(url.pathname.split("/")[5] ?? ""));
    if (!ref) throw new HttpError(400, bt("b.http.pi.inboxAttachmentsApi.1"));
    if (!context.stateDir) throw new HttpError(503, bt("b.http.pi.inboxAttachmentsApi.2"));
    try {
      const file = await fetchEventAttachment(context.database, { stateDir: context.stateDir, fetch: context.fetch }, ref.eventId, ref.index);
      const disposition = url.searchParams.get("download") === "1" ? "attachment" : "inline";
      return new Response(Bun.file(file.path), {
        headers: {
          "content-type": file.mime,
          "content-length": String(file.size),
          "content-disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
          "cache-control": "private, max-age=86400",
          "x-content-type-options": "nosniff",
          "content-security-policy": "sandbox; default-src 'none'; img-src 'self'; media-src 'self'",
        }
      });
    } catch (error) {
      if (error instanceof AttachmentError) throw new HttpError(error.status, error.message);
      throw error;
    }
  });
}
