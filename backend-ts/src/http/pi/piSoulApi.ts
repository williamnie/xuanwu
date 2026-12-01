/**
 * TD-7 第 8 节：Soul 接口。
 *
 * | GET  /api/pi/soul          | 当前内容、revision、编译预览、分拣摘要与两节是否取到 |
 * | PUT  /api/pi/soul          | 保存 `{ content, expected_revision }`；revision 不一致 409 |
 * | GET  /api/pi/soul/history  | 历史版本（新到旧） |
 * | POST /api/pi/soul/revert   | `{ revision, expected_revision }` 回滚到某个版本（产生新 revision） |
 * | GET  /api/pi/soul/export   | 导出 Markdown |
 *
 * 只有用户能写：托管执行者（`x-xuanwu-managed-execution: 1`）写入一律 403。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import {
  getPiSoul,
  listPiSoulHistory,
  PiSoulHistoryNotFoundError,
  PiSoulRevisionConflictError,
  revertPiSoul,
  savePiSoul,
  type PiSoul
} from "../../db/repositories/pi/soul.ts";
import {
  compileSoul,
  SOUL_MAX_CHARS,
  SOUL_TRIAGE_SUMMARY_MAX_CHARS,
  soulLength,
  soulTriageSectionStatus,
  soulTriageSummary
} from "../../pi/soul/soul.ts";
import { cleanString } from "../../util/values.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import { bt } from "../../i18n/text.ts";

export function registerPiSoulRoutes(router: Router, context: { database: RunnerDatabase }): void {
  router.get("/api/pi/soul", () => json(soulView(getPiSoul(context.database))));
  router.put("/api/pi/soul", (request) => putSoul(context.database, request));
  router.get("/api/pi/soul/history", (request) => historyResponse(context.database, request));
  router.post("/api/pi/soul/revert", (request) => revertSoul(context.database, request));
  router.get("/api/pi/soul/export", () => exportSoul(context.database));
}

export function soulView(soul: PiSoul) {
  const sections = soulTriageSectionStatus(soul.content);
  return {
    ...soul,
    chars: soulLength(soul.content),
    max_chars: SOUL_MAX_CHARS,
    compiled: compileSoul(soul.content),
    triage_summary: soulTriageSummary(soul.content),
    triage_summary_max_chars: SOUL_TRIAGE_SUMMARY_MAX_CHARS,
    triage_sections: sections,
    warnings: sections.filter((section) => !section.found)
      .map((section) => bt("b.http.pi.piSoulApi.1", { title: section.title }))
  };
}

async function putSoul(db: RunnerDatabase, request: Request): Promise<Response> {
  const actor = requireSoulUser(request);
  const body = await objectBody(request);
  return write(() => savePiSoul(db, { content: body.content, expected_revision: body.expected_revision }, {
    actor, reason: cleanString(request.headers.get("x-change-reason")) || "Soul updated", source: "soul_http"
  }));
}

async function revertSoul(db: RunnerDatabase, request: Request): Promise<Response> {
  const actor = requireSoulUser(request);
  const body = await objectBody(request);
  return write(() => revertPiSoul(db, { revision: body.revision, expected_revision: body.expected_revision }, {
    actor, reason: cleanString(request.headers.get("x-change-reason")), source: "soul_http"
  }));
}

function historyResponse(db: RunnerDatabase, request: Request): Response {
  const limit = Number(new URL(request.url).searchParams.get("limit") ?? 100);
  return json({ items: listPiSoulHistory(db, Number.isFinite(limit) ? limit : 100) });
}

function exportSoul(db: RunnerDatabase): Response {
  const soul = getPiSoul(db);
  const content = soul.content.endsWith("\n") ? soul.content : `${soul.content}\n`;
  return new Response(content, {
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "content-disposition": `attachment; filename="soul-r${soul.revision}.md"`
    }
  });
}

function requireSoulUser(request: Request): string {
  if (cleanString(request.headers.get("x-xuanwu-managed-execution")) === "1") {
    throw new HttpError(403, bt("b.http.pi.piSoulApi.2"));
  }
  return (cleanString(request.headers.get("x-runner-actor")) || "operator").slice(0, 80);
}

export async function objectBody(request: Request): Promise<Record<string, unknown>> {
  const body = await parseJsonBody(request);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "request body must be an object");
  return body as Record<string, unknown>;
}

function write(action: () => PiSoul): Response {
  try {
    return json(soulView(action()));
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error instanceof PiSoulRevisionConflictError) {
      return json({ message: error.message, current_revision: error.actualRevision }, { status: 409 });
    }
    if (error instanceof PiSoulHistoryNotFoundError) throw new HttpError(404, error.message);
    if (error instanceof Error) throw new HttpError(400, error.message);
    throw error;
  }
}
