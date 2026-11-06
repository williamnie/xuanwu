/**
 * ADR-XW-0099：手机 App 的 HTTP 入口，统一挂在 `/api/app/*` 下，走与其它 `/api/*` 相同的 bearer 鉴权。
 *
 * 当前只有 `GET /api/app/meta`（合同版本握手）。卡片投影 `GET /api/app/feed`、实时流 `GET /api/app/events`、
 * 决定 `POST /api/app/cards/:id/decision` 与设备配对在 M1 实现，形状以 `app/appContract.ts` 为准。
 */
import { appMeta } from "../../app/appContract.ts";
import { json } from "../errors.ts";
import type { Router } from "../router.ts";

type AppRoutesContext = { now?: () => Date };

export function registerAppRoutes(router: Router, context: AppRoutesContext = {}): void {
  router.get("/api/app/meta", () => json(appMeta(context.now?.() ?? new Date())));
}
