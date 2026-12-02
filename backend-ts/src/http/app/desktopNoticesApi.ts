/**
 * 设置 → 通知里的「电脑通知」：
 *
 * | GET  | /api/desktop-notices          | 中心本机和各节点：在线、能不能弹、开没开 |
 * | PUT  | /api/desktop-notices/:id      | { enabled }：这台电脑弹不弹 |
 * | POST | /api/desktop-notices/:id/test | 立刻试发一条 |
 */
import { LOCAL_TARGET, type DesktopNotices } from "../../app/desktopNotices.ts";
import { bt } from "../../i18n/text.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import { requireAutonomyUser } from "../pi/piAutonomyApi.ts";
import type { Router } from "../router.ts";

export function registerDesktopNoticeRoutes(router: Router, notices: DesktopNotices): void {
  const view = async () => json({ targets: await notices.targets() }, { headers: { "cache-control": "no-store" } });
  const target = (request: Request) => {
    requireAutonomyUser(request);
    const id = decodeURIComponent(new URL(request.url).pathname.split("/")[3] ?? "");
    if (!notices.known(id)) throw new HttpError(404, bt("b.http.app.desktopNoticesApi.1"));
    if (id === LOCAL_TARGET) notices.rememberWebOrigin(request.headers.get("origin") ?? "");
    return id;
  };
  router.get("/api/desktop-notices", view);
  router.put("/api/desktop-notices/:id", async request => {
    const id = target(request);
    const body = await parseJsonBody(request) as { enabled?: unknown } | null;
    if (typeof body?.enabled !== "boolean") throw new HttpError(400, "enabled must be a boolean");
    notices.setEnabled(id, body.enabled);
    return view();
  });
  router.post("/api/desktop-notices/:id/test", async request => {
    const id = target(request);
    try { await notices.test(id); }
    catch (error) { throw new HttpError(409, redactSensitiveText(error instanceof Error ? error.message : String(error)).slice(0, 300)); }
    return json({ ok: true });
  });
}
