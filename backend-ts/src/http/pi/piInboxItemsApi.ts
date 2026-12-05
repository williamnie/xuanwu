/**
 * TD-5 第 3 节：待我处理里 Inbox 事项的写操作（读走 `/api/command-center/inbox` 的 `inbox` 来源）。
 *
 * | POST /api/pi/inbox/proposals/:id/send     回复草稿"发送" / "改了再发"（body.content） |
 * | POST /api/pi/inbox/todos/:id/complete     待办"完成" |
 * | POST /api/pi/inbox/todos/:id/dismiss      待办"忽略" |
 * | POST /api/pi/inbox/todos/:id/reopen       关掉的待办重新打开 |
 * | GET  /api/pi/inbox/todos?days=14          待办列表：开着的 + 最近 N 天关掉的（含怎么关的） |
 * | GET  /api/pi/inbox/digest                 顶部汇报与"我替你处理了"（只读）     |
 * | GET  /api/pi/brain/events                  玄武账本（只读，见 piBrainApi.ts）    |
 * | POST /api/pi/inbox/closed/undo            { undo_id }：撤销一次"办完了"的关闭  |
 *
 * 丢弃草稿、批准 / 驳回提醒与 triage issue、"批准，以后同类自动"沿用 `/api/pi/action-proposals/:id/*`；
 * 放开提示的回应沿用 `/api/pi/autonomy/rules/:id/suggestion`。
 * 写操作只接受用户：托管执行者 403；操作者取 `x-runner-actor`（缺省 `operator`）。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import type { EventBus } from "../../events/bus.ts";
import { closeTodo, listTodos, reopenTodo, TodoError } from "../../pi/inbox/todos.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { getActionProposal, updateActionProposalActions } from "../../db/repositories/pi/actionProposals.ts";
import { isInboxProposal } from "../../pi/actions/inboxAutonomy.ts";
import { inboxDigest } from "../../pi/inbox/inboxDigest.ts";
import { reopenChatItems } from "../../pi/inbox/replyClose.ts";
import { INBOX_REPLY_MAX_LENGTH } from "../../pi/inbox/inboxReplySend.ts";
import { assertDraftFreshForSend, StaleDraftError } from "../../pi/matters/matterDrafts.ts";
import { recordDraftEditPreference } from "../../pi/feedback/behaviorFeedback.ts";
import { cleanString } from "../../util/values.ts";
import { HttpError, json } from "../errors.ts";
import type { Router } from "../router.ts";
import { resolveProposalDecision } from "../work/attentionDecisionService.ts";
import type { PiActionDecisionContext } from "./piActionDecision.ts";
import { requireAutonomyUser, objectBody } from "./piAutonomyApi.ts";
import { registerPiBrainRoutes } from "./piBrainApi.ts";
import { registerPiHostShellRoutes } from "./piHostShellApi.ts";

import { registerRuleSuggestionRoutes } from "./piRuleSuggestions.ts";

export type PiInboxItemsApiContext = PiActionDecisionContext & { database: RunnerDatabase; bus?: EventBus };

export const INBOX_REPLY_SEND_REQUESTED_EVENT = "inbox.reply_send_requested";
export const INBOX_TODO_UPDATED_EVENT = "attention.inbox_todo_updated";

export function registerPiInboxItemRoutes(router: Router, context: PiInboxItemsApiContext): void {
  router.post("/api/pi/inbox/proposals/:id/send", (request) => sendReply(context, request));
  router.post("/api/pi/inbox/todos/:id/complete", (request) => updateTodo(context, request, "actioned"));
  router.post("/api/pi/inbox/todos/:id/dismiss", (request) => updateTodo(context, request, "ignored"));
  router.post("/api/pi/inbox/todos/:id/reopen", (request) => reopen(context, request));
  router.get("/api/pi/inbox/todos", (request) => json(listTodos(context.database, { days: Number(new URL(request.url).searchParams.get("days") ?? 14) || 14 })));
  router.get("/api/pi/inbox/digest", () => json({ digest: inboxDigest(context.database) }));
  registerRuleSuggestionRoutes(router, context);
  registerPiBrainRoutes(router, context);
  registerPiHostShellRoutes(router, context);
  router.post("/api/pi/inbox/closed/undo", async (request) => {
    const actor = requireAutonomyUser(request);
    try {
      return json(reopenChatItems(context.database, (await objectBody(request)).undo_id, actor));
    } catch (error) {
      throw new HttpError(409, error instanceof Error ? error.message : String(error));
    }
  });
}

async function sendReply(context: PiInboxItemsApiContext, request: Request): Promise<Response> {
  const actor = requireAutonomyUser(request);
  const id = routeValue(request, "proposals");
  const body = await objectBody(request);
  const proposal = getActionProposal(context.database, id);
  if (!proposal) throw new HttpError(404, "action proposal not found");
  if (!isInboxProposal(proposal)) throw new HttpError(400, "only inbox reply drafts can be sent here");
  if (proposal.status !== "proposed") throw new HttpError(409, "reply draft already handled");
  const action = proposal.actions[0];
  if (proposal.actions.length !== 1 || action?.type !== "message.reply_draft") {
    throw new HttpError(400, "proposal is not a reply draft");
  }
  try {
    assertDraftFreshForSend(context.database, "pi_action_proposal", proposal.id, { bus: context.bus });
  } catch (error) {
    if (error instanceof StaleDraftError) throw new HttpError(409, error.message);
    throw error;
  }
  const original = cleanString(action.payload.draft);
  const content = typeof body.content === "string" ? body.content.trim() : original;
  if (content === "") throw new HttpError(400, "reply content is required");
  if (content.length > INBOX_REPLY_MAX_LENGTH) throw new HttpError(400, `reply content exceeds ${INBOX_REPLY_MAX_LENGTH} characters`);
  const edited = content !== original;
  // 草稿 → 代发：动作类型与正文由用户这一步决定；回复目标仍由执行侧从会话读取。
  updateActionProposalActions(context.database, proposal.id, [{
    ...action,
    type: "message.reply_send",
    payload: { ...action.payload, draft: content, content, text: content, edited_by_user: edited }
  }]);
  createPiActionEvent(context.database, {
    action_id: `proposal:${proposal.id}`, actor, event_type: INBOX_REPLY_SEND_REQUESTED_EVENT, decision: "send",
    reason: edited ? "user edited and sent the inbox reply draft" : "user sent the inbox reply draft",
    payload_json: JSON.stringify({ proposal_id: proposal.id, edited, length: content.length })
  });
  if (edited) {
    recordDraftEditPreference(context.database, {
      proposal,
      originalDraft: original,
      editedDraft: content,
      actor
    });
  }
  const result = await resolveProposalDecision(context, proposal.id, "approve", { actor, reason: "user sent inbox reply draft" });
  return json(result);
}

async function updateTodo(context: PiInboxItemsApiContext, request: Request, status: "actioned" | "ignored"): Promise<Response> {
  const actor = requireAutonomyUser(request);
  const id = Number(routeValue(request, "todos"));
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, "invalid todo id");
  const updated = todoCall(() => closeTodo(context.database, id, status, actor));
  context.bus?.publish({
    type: INBOX_TODO_UPDATED_EVENT, payload: JSON.stringify({ attention_item_id: id, status }), created_at: new Date().toISOString()
  });
  return json({ id: updated.id, status });
}

function reopen(context: PiInboxItemsApiContext, request: Request): Response {
  const actor = requireAutonomyUser(request);
  const id = Number(routeValue(request, "todos"));
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, "invalid todo id");
  const todo = todoCall(() => reopenTodo(context.database, id, actor));
  context.bus?.publish({
    type: INBOX_TODO_UPDATED_EVENT, payload: JSON.stringify({ attention_item_id: id, status: "new" }), created_at: new Date().toISOString()
  });
  return json(todo);
}

function todoCall<T>(run: () => T): T {
  try { return run(); } catch (error) {
    if (error instanceof TodoError) throw new HttpError(error.status, error.message);
    throw error;
  }
}

function routeValue(request: Request, segment: string): string {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const raw = decodeURIComponent(parts[parts.indexOf(segment) + 1] ?? "").trim();
  if (raw === "") throw new HttpError(400, "id is required");
  return raw;
}
