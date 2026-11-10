/**
 * TD-1 7.4 第 3 条：会话绑定项目提示的接口。
 *
 * | GET  /api/pi/inbox/project-binding-suggestions       还没处理的提示（会话、项目、确认次数） |
 * | POST /api/pi/inbox/project-binding-suggestions/:id   回应（accept: true 绑定 / false 不用了） |
 *
 * 写操作只接受用户：托管执行者 403（与会话页手动绑定同一规则：模型不能绑定会话）。
 * 绑定成功后经 SSE 推 `inbox.chat_updated`，会话页与手动绑定一样刷新。
 */
import {
  listOpenProjectBindingSuggestions, ProjectBindingSuggestionError, respondProjectBindingSuggestion
} from "../../pi/inbox/projectBindingSuggestion.ts";
import { HttpError, json } from "../errors.ts";
import type { Router } from "../router.ts";
import { publishInboxChatUpdated, type PiInboxApiContext } from "./piInboxApi.ts";
import { clock, objectBody, pathID, requireUser } from "./piInboxRequest.ts";

export function registerPiInboxBindingSuggestionRoutes(router: Router, context: PiInboxApiContext): void {
  router.get("/api/pi/inbox/project-binding-suggestions", () => json(listOpenProjectBindingSuggestions(context.database)));
  router.post("/api/pi/inbox/project-binding-suggestions/:id", (request) => respond(context, request));
}

async function respond(context: PiInboxApiContext, request: Request): Promise<Response> {
  const actor = requireUser(request);
  const id = pathID(request, "project-binding-suggestions");
  const body = await objectBody(request);
  if (typeof body.accept !== "boolean") throw new HttpError(400, "accept 必须是布尔值");
  const accept = body.accept;
  const now = clock(context);
  let result: ReturnType<typeof respondProjectBindingSuggestion>;
  try {
    result = context.database.transaction(() => respondProjectBindingSuggestion(context.database, id, accept, actor, now)).immediate();
  } catch (error) {
    if (error instanceof ProjectBindingSuggestionError) throw new HttpError(error.status, error.message);
    throw error;
  }
  if (result.applied) publishInboxChatUpdated(context.bus, result.chat_id, "project");
  return json(result);
}
