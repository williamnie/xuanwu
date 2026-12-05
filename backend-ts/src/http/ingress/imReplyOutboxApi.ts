import {
  approveImReplyDraft,
  getImReplyDraft,
  listImReplyDrafts,
  listSyncOutbox,
  rejectImReplyDraft
} from "../../db/repositories/imReplyOutbox.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import type { FeishuConnectorConfig } from "../../integrations/feishu/feishu.ts";
import { createFeishuMessageClient } from "../../integrations/feishu/feishuClient.ts";
import { dispatchFeishuOutbox, type FeishuMessageSender } from "../../integrations/feishu/feishuOutboxDispatcherCompat.ts";
import type { ImChannelRegistry } from "../../integrations/im/imChannelContracts.ts";
import { dispatchImOutbox } from "../../pi/notifications/imReplyOutboxDispatcher.ts";
import { assertDraftFreshForSend, type DraftEventPublisher } from "../../pi/matters/matterDrafts.ts";
import { HttpError, json } from "../errors.ts";
import type { Router } from "../router.ts";
import { cleanString } from "../../util/values.ts";
import { parseOptionalObjectBody as optionalObjectBody } from "../readApiRoutes.ts";
import { bt } from "../../i18n/text.ts";

type ImReplyOutboxContext = {
  bus?: DraftEventPublisher;
  config?: FeishuConnectorConfig;
  database: RunnerDatabase;
  feishuSender?: FeishuMessageSender;
  imChannels?: ImChannelRegistry;
};

export function registerImReplyOutboxRoutes(router: Router, context: ImReplyOutboxContext): void {
  router.get("/api/im-reply-drafts", (request) => json(listImReplyDrafts(context.database, queryFilter(request))));
  router.get("/api/im-reply-drafts/:id", (request) => draftResponse(context, request));
  router.post("/api/im-reply-drafts/:id/approve", (request) => approveResponse(context, request));
  router.post("/api/im-reply-drafts/:id/reject", async (request) => rejectResponse(context, request));
  router.get("/api/sync-outbox", (request) => json(listSyncOutbox(context.database, queryFilter(request))));
  router.post("/api/sync-outbox/dispatch", (request) => dispatchResponse(context, request));
}

function draftResponse(context: ImReplyOutboxContext, request: Request): Response {
  const draft = getImReplyDraft(context.database, draftID(request));
  if (!draft) throw new HttpError(404, "im reply draft not found");
  return json(draft);
}

function approveResponse(context: ImReplyOutboxContext, request: Request): Response {
  try {
    const id = draftID(request);
    assertDraftFreshForSend(context.database, "im_reply_draft", id, { bus: context.bus });
    return json(approveImReplyDraft(context.database, id));
  } catch (error) {
    throw outboxHttpError(error);
  }
}

async function rejectResponse(context: ImReplyOutboxContext, request: Request): Promise<Response> {
  const body = await optionalObjectBody(request);
  try {
    return json(rejectImReplyDraft(context.database, draftID(request), {
      reason: cleanString(body.reason || body.rejection_reason)
    }));
  } catch (error) {
    throw outboxHttpError(error);
  }
}

async function dispatchResponse(context: ImReplyOutboxContext, request: Request): Promise<Response> {
  const body = await optionalObjectBody(request);
  try {
    if (context.imChannels) {
      return json(await dispatchImOutbox({
        database: context.database,
        limit: positiveNumber(body.limit),
        resolveConnector: (source) => context.imChannels!.get(source).connector,
        source: cleanString(body.source) || undefined
      }));
    }
    if (!context.config) throw new HttpError(503, "im channel registry is not configured");
    return json(await dispatchFeishuOutbox({
      config: context.config,
      database: context.database,
      limit: positiveNumber(body.limit),
      sender: context.feishuSender ?? createFeishuMessageClient({ config: context.config })
    }));
  } catch (error) {
    throw outboxHttpError(error);
  }
}

function queryFilter(request: Request): { source: string; status: string } {
  const params = new URL(request.url).searchParams;
  return { source: cleanString(params.get("source")), status: cleanString(params.get("status")) };
}

function draftID(request: Request): number {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const raw = parts[parts.indexOf("im-reply-drafts") + 1] ?? "";
  if (!/^[0-9]+$/.test(raw)) throw new HttpError(400, bt("b.http.ingress.imReplyOutboxApi.1"));
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, bt("b.http.ingress.imReplyOutboxApi.1"));
  return id;
}

function outboxHttpError(error: unknown): HttpError {
  if (error instanceof Error && error.message.includes("not found")) return new HttpError(404, error.message);
  if (error instanceof Error) return new HttpError(409, error.message);
  return new HttpError(400, "im reply outbox operation failed");
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}
