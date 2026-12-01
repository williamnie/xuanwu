/**
 * "告诉 Pi"接口（docs/design/personal-agent-experience.md 5.4）。只接受用户：托管执行者 403。
 *
 * | POST /api/pi/tell        { text, chat_id? }：Pi 理解这句话、按白名单改一处、回执 |
 * | POST /api/pi/tell/undo   { undo_id }：撤销那一处                                 |
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { TriageModelUnavailableError, type TriageModel } from "../../pi/inbox/triageRunner.ts";
import { tellPi, TellError } from "../../pi/tell/tellPi.ts";
import { undoTell } from "../../pi/tell/tellUndo.ts";
import { cleanString } from "../../util/values.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import { bt } from "../../i18n/text.ts";

export function registerTellRoutes(router: Router, context: { database: RunnerDatabase; model?: () => TriageModel | undefined }): void {
  router.post("/api/pi/tell", async (request) => guarded(async () => {
    const body = await objectBody(request);
    const chatId = Number(body.chat_id ?? 0);
    return json(await tellPi(context.database, {
      text: body.text, chatId: Number.isSafeInteger(chatId) && chatId > 0 ? chatId : 0, actor: requireUser(request),
      model: context.model?.(), signal: request.signal
    }));
  }));
  router.post("/api/pi/tell/undo", async (request) => guarded(async () => {
    const actor = requireUser(request);
    return json(undoTell(context.database, (await objectBody(request)).undo_id, actor));
  }));
}

async function guarded(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof TellError) throw new HttpError(error.status, error.message);
    if (error instanceof TriageModelUnavailableError) throw new HttpError(409, bt("b.http.pi.tellApi.1", { message: error.message }));
    if (error instanceof HttpError || (error instanceof DOMException && error.name === "AbortError")) throw error;
    throw new HttpError(502, bt("b.http.pi.tellApi.2", { value: error instanceof Error ? error.message : String(error) }));
  }
}

export async function objectBody(request: Request): Promise<Record<string, unknown>> {
  const parsed = await parseJsonBody(request).catch(() => null) as unknown;
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
}

function requireUser(request: Request): string {
  if (cleanString(request.headers.get("x-xuanwu-managed-execution")) === "1") throw new HttpError(403, bt("b.http.pi.tellApi.3"));
  return (cleanString(request.headers.get("x-runner-actor")) || "operator").slice(0, 80);
}
