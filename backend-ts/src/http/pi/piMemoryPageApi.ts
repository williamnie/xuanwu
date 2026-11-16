import { refreshMemoryDigestIfDue } from "../../pi/memory/memoryDigest.ts";
// TD-9 第 3.4、4、5 节及 #1075：记忆导出与本机、节点记忆导入（逐条筛选）。
import type { NodeHub } from "../../nodes/hub.ts";
import { scanMemoryImportMachines } from "../../pi/memory/memoryImportMachines.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { listPiMemoryItems, type PiMemoryItemFilter } from "../../db/repositories/pi.ts";
import { exportMemoryMarkdown, filterMemoryPageItems, MEMORY_PAGE_CATEGORIES, MEMORY_PAGE_STATUSES } from "../../pi/memory/memoryExport.ts";
import { memoryCategory } from "../../pi/memory/memoryPolicy.ts";
import {
  acceptMemoryImportCandidate,
  ignoreMemoryImportCandidate,
  listMemoryImportCandidates,
  MemoryImportError,
  memoryImportCounts
} from "../../pi/memory/memoryImport.ts";
import { cleanString } from "../../util/values.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import { isLocalRequest } from "./piLocalPiImportApi.ts";

// localSkillHomeDir：本机用户目录（测试注入）；导入扫描读其下的 .codex/memories 与 .claude/projects。
export type PiMemoryPageContext = { database: RunnerDatabase; nodeHub?: NodeHub; localSkillHomeDir?: string };

export function registerPiMemoryPageRoutes(router: Router, context: PiMemoryPageContext): void {
  router.get("/api/pi/memory", (request) => json(listMemoryPageItems(context, request)
    .map((item) => ({ ...item, category: memoryCategory(item.kind) }))));
  router.get("/api/pi/memory/digest-card", () => json(refreshMemoryDigestIfDue(context.database)));
  router.get("/api/pi/memory/export", (request) => exportMemoryResponse(context, request));
  // 不提供不经筛选的批量入库入口：别的 agent 的指令不能绕过用户进库。
  router.post("/api/pi/memory/import/scan", async (request) => json({
    ...await scanMemoryImportMachines(context),
    // 4.4：读取的是运行玄武那台机器上的用户目录；远程访问时页面据此提示。
    server_local: isLocalRequest(request)
  }));
  router.get("/api/pi/memory/import/candidates", (request) => importResponse(() => ({
    candidates: listMemoryImportCandidates(context.database, { status: new URL(request.url).searchParams.get("status") ?? "new" }),
    counts: memoryImportCounts(context.database)
  })));
  router.post("/api/pi/memory/import/candidates/:id/accept", async (request) => acceptImportResponse(context, request));
  router.post("/api/pi/memory/import/candidates/:id/ignore", (request) => importResponse(() =>
    ignoreMemoryImportCandidate(context.database, candidateID(request))));
}

// 仓库层筛 authority / scope / disabled；category、"已过期"、关键词在 filterMemoryPageItems 里补。
function listMemoryPageItems(context: PiMemoryPageContext, request: Request) {
  const params = new URL(request.url).searchParams;
  const category = cleanString(params.get("category"));
  if (category && !(MEMORY_PAGE_CATEGORIES as readonly string[]).includes(category)) {
    throw new HttpError(400, `category must be one of ${MEMORY_PAGE_CATEGORIES.join(", ")}`);
  }
  return filterMemoryPageItems(listPiMemoryItems(context.database, memoryFilter(request)), {
    category, status: cleanString(params.get("status")).toLowerCase(), q: cleanString(params.get("q"))
  });
}

function memoryFilter(request: Request): PiMemoryItemFilter {
  const params = new URL(request.url).searchParams;
  const status = cleanString(params.get("status")).toLowerCase();
  if (status && !(MEMORY_PAGE_STATUSES as readonly string[]).includes(status) && status !== "candidate") {
    throw new HttpError(400, `status must be one of ${MEMORY_PAGE_STATUSES.join(", ")}`);
  }
  const statusDisabled = statusParam(status);
  const authority = cleanString(params.get("authority"));
  // TD-4 第 7 节：pending_review = 仍生效、尚未被用户确认的推断记忆。
  return {
    authority: status === "pending_review" ? authority || "source_inferred" : authority,
    disabled: statusDisabled ?? disabledParam(params.get("disabled")),
    layer: cleanString(params.get("layer")),
    memoryType: cleanString(params.get("memory_type")),
    scope: cleanString(params.get("scope")),
    scopeId: cleanString(params.get("scope_id"))
  };
}

function statusParam(value: string | null): number | undefined {
  const text = cleanString(value).toLowerCase();
  if (text === "active" || text === "pending_review" || text === "expired") return 0;
  if (text === "candidate" || text === "disabled") return 1;
  return undefined;
}

function disabledParam(value: string | null): number | undefined {
  const text = cleanString(value).toLowerCase();
  if (text === "") return undefined;
  return text === "1" || text === "true" ? 1 : 0;
}

function exportMemoryResponse(context: PiMemoryPageContext, request: Request): Response {
  const params = new URL(request.url).searchParams;
  const format = cleanString(params.get("format")) || "markdown";
  if (format !== "markdown") throw new HttpError(400, "format must be markdown");
  const includeDisabled = disabledParam(params.get("include_disabled")) === 1;
  const body = exportMemoryMarkdown(listPiMemoryItems(context.database), { includeDisabled });
  return new Response(body, {
    headers: { "content-type": "text/markdown; charset=utf-8", "content-disposition": 'attachment; filename="xuanwu-memory.md"' }
  });
}

async function acceptImportResponse(context: PiMemoryPageContext, request: Request): Promise<Response> {
  const id = candidateID(request);
  const raw = await objectBody(request);
  const unknown = Object.keys(raw).filter((key) => !["content", "kind"].includes(key));
  if (unknown.length) throw new HttpError(400, `unsupported import fields: ${unknown.join(", ")}`);
  const field = (key: "content" | "kind"): string | undefined => {
    const value = raw[key];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "string") throw new HttpError(400, `${key} must be a string`);
    return value;
  };
  const content = field("content");
  const kind = field("kind");
  return importResponse(() => acceptMemoryImportCandidate(context.database, id, { content, kind, authorizedBy: "manual_settings" }));
}

function importResponse(action: () => unknown): Response {
  try {
    return json(action());
  } catch (error) {
    if (error instanceof MemoryImportError) throw new HttpError(error.status, error.message);
    throw error;
  }
}

async function objectBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await parseJsonBody(request);
    return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
  } catch (error) {
    if (error instanceof HttpError) throw new HttpError(400, "请求体不是合法 JSON");
    throw error;
  }
}

function candidateID(request: Request): number {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const value = Number(parts[parts.indexOf("candidates") + 1]);
  if (!Number.isSafeInteger(value) || value < 1) throw new HttpError(400, "import candidate id must be a positive integer");
  return value;
}
