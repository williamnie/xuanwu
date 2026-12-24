import { announceAppMessagesOn } from "../../app/appMessageArrivals.ts";
import { isPiConversationBusyError } from "../../pi/runtime/piConversationBusy.ts";
import { waitForPiConversationIdle } from "../pi/piConversationSteer.ts";
import { registerAppSettingsRoutes } from "./appSettingsApi.ts";
import { registerAppTodoRoutes } from "./appTodosApi.ts";
import { registerAppVoiceRoutes } from "./appVoiceApi.ts";
import { resolveVoiceProviderConfig, updateVoiceAutoSpeak } from "../settings/voiceSettingsApi.ts";
import { registerPiMattersRoutes } from "../pi/piMattersApi.ts";
import { registerPrecedentAskRoutes } from "../pi/precedentAskApi.ts";
import { registerTodoOfferRoutes } from "../pi/todoOfferApi.ts";
import { registerStandingRoutes } from "../pi/standingApi.ts";
import { registerOwnSessionLinkRoutes } from "../pi/ownSessionLinkApi.ts";
import { SessionContinuations } from "../../app/sessionContinuations.ts";
import { MOBILE_CONVERSATION_ID } from "../../pi/brain/brainPromptSection.ts";
import type { NodeHub } from "../../nodes/hub.ts";
import { registerAppPushRoutes } from "./appPushApi.ts";
import { startAppPush } from "../../app/appPush.ts";
import { DesktopNotices } from "../../app/desktopNotices.ts";
import { registerDesktopNoticeRoutes } from "./desktopNoticesApi.ts";
import { localWebOrigin } from "../../config/paths.ts";
import { markAppPresence } from "../../app/appPresence.ts";
import { followupAppDelivery } from "./appFollowup.ts";
import { registerAppRunRoutes } from "./appRunApi.ts";
import { registerAgentSessionRoutes } from "./agentSessionApi.ts";
import { appMeta, checkAppContract, type AppCardDecisionRequest, type AppHideDelivery, type AppFeedItem, type AppFeedPage, type AppSayRequest, type AppStreamEvent, type AppCard } from "../../app/appContract.ts";
import { appCardContext, recentAppCardRefsContext, saveAppMessageCardRef } from "../../app/appMessageCardRefs.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { createAppFeedUpdates, type AppFeedUpdates, type FeedNotice } from "../../app/appFeedUpdates.ts";
import { EventBus } from "../../events/bus.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import { createBoundedEventStream } from "../boundedEventStream.ts";
import { runPiConversationPrompt, type PiConversationContext } from "../pi/piConversationApi.ts";
import { hideAppDelivery } from "./hideAppDelivery.ts";
import { decideAppCard } from "./appDecisions.ts";
import { deviceToken, validDeviceToken } from "./deviceTokens.ts";
import type { TriageModel } from "../../pi/inbox/triageRunner.ts";
import { requireAutonomyUser } from "../pi/piAutonomyApi.ts";
import { markBriefRead } from "../../pi/briefs/briefs.ts";
import { assistantName } from "../../app/assistantName.ts";
import { appAttachmentView, appPromptWithAttachments, resolveAppAttachments, saveAppMessageAttachments } from "../../app/appMessageAttachments.ts";
import { createAttachmentUpload, getUpload, uploadContentHeaders } from "../../db/repositories/uploads.ts";
import { readFileSync } from "node:fs";
import { saveAppMessageTools } from "../../app/appMessageTools.ts";
import { mergeToolActivity, type ToolActivity } from "../../pi/runtime/toolActivity.ts";
import { bt } from "../../i18n/text.ts";
import { appLanguage } from "../../i18n/language.ts";

export type AppContext = PiConversationContext & {
  nodeHub?: NodeHub;
  now?: () => Date;
  revisionModel?: TriageModel;
  conversationPrompt?: typeof runPiConversationPrompt;
  /** 测试用：等对话空闲。 */
  waitForIdle?: (conversationId: string) => Promise<boolean>;
  /** 手机、网页 Pi 对话与会话关联卡共享这个续聊服务。 */
  continuations?: SessionContinuations;
};

/** 返回同一个实例供网页 Pi 路由使用，以共享在途投递和节点回执。 */
export function registerAppRoutes(router: Router, context?: AppContext | { now?: () => Date }): SessionContinuations | undefined {
  router.get("/api/app/meta", () => json(appMeta(
    context?.now?.() ?? new Date(),
    context && "database" in context ? assistantName(context.database) : undefined,
    context && "database" in context ? appLanguage(context.database) : undefined
  )));
  if (!context || !("database" in context)) return;
  const active = context as AppContext;
  const bus = active.bus ?? new EventBus();
  const runtime = { ...active, bus };
  announceAppMessagesOn(active.database, bus);
  let lastTimings: Array<[string, number]> = [];
  const updates = createAppFeedUpdates(bus, () => {
    const projected = projectAppFeed(active.database, active.now?.());
    lastTimings = projected.timings;
    return projected.page;
  });
  registerAppRunRoutes(router, runtime, updates);
  registerAppPushRoutes(router, active.database);
  registerAppSettingsRoutes(router, active.database, bus);
  registerAppTodoRoutes(router, active.database, bus, active.now);
  registerPiMattersRoutes(router, { database: active.database, bus }, "/api/app/matters");
  registerAppVoiceRoutes(router, {
    config: () => resolveVoiceProviderConfig({ config: active.config, database: active.database }),
    saveAutoSpeak: (autoSpeak) => updateVoiceAutoSpeak({ config: active.config, database: active.database }, autoSpeak),
  });
  const continuations = active.continuations ?? new SessionContinuations({ database: active.database, bus, nodeHub: active.nodeHub, providers: active.providers, providersRegistry: active.providersRegistry, stateDir: active.config?.stateDir });
  registerAgentSessionRoutes(router, active.database, bus, active.now, continuations);
  runtime.continuations = continuations;
  registerOwnSessionLinkRoutes(router, runtime, continuations);
  registerPrecedentAskRoutes(router, runtime);
  registerTodoOfferRoutes(router, runtime);
  registerStandingRoutes(router, runtime);
  startAppPush(active.database, updates);
  // 网页和中心分进程时，中心自己的地址只有接口、没有网页（webDir 为空），退回网页的默认地址。
  const webAddr = active.config?.webDir ? active.config.addr : undefined;
  registerDesktopNoticeRoutes(router, new DesktopNotices({
    database: active.database, updates, hub: active.nodeHub, localUrl: localWebOrigin(webAddr), now: active.now
  }));
  router.get("/api/app/feed", () => {
    const page = updates.readFreshPage();
    // 投影分段耗时，便于在线上定位慢在哪一段（只含段名和毫秒数）。
    const timing = lastTimings.map(([name, ms]) => `${name};dur=${ms.toFixed(1)}`).join(", ");
    return json(page, { headers: { "cache-control": "no-store", "server-timing": timing } });
  });
  router.get("/api/app/events", request => appEvents(runtime, request, updates));
  // M3.3：通知后台唤醒时只拉一张卡，不拉整页信息流。
  router.get("/api/app/cards/:id", request => {
    const id = decodeURIComponent(new URL(request.url).pathname.split("/").at(-1)!);
    const item = updates.readFreshPage().items.find(row => row.type === "card" && row.card.id === id);
    if (item?.type !== "card") throw new HttpError(404, "card not found");
    return json(item.card, { headers: { "cache-control": "no-store" } });
  });
  router.post("/api/app/briefs/:id/read", request => {
    requireAutonomyUser(request);
    const id = Number(decodeURIComponent(new URL(request.url).pathname.split("/").at(-2)!));
    if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, bt("b.http.app.appApi.1"));
    if (!markBriefRead(active.database, id, active.now?.())) throw new HttpError(404, "brief not found");
    bus.publish({ type: "app.feed_changed" });
    return json({ ok: true });
  });
  router.post("/api/app/cards/:id/decision", async request => {
    requireAutonomyUser(request);
    const body = await parseJsonBody(request);
    if (checkAppContract("app.card_decision.v1", body).length) throw new HttpError(400, "invalid card decision");
    const id = decodeURIComponent(new URL(request.url).pathname.split("/").at(-2)!);
    await decideAppCard(runtime, id, body as AppCardDecisionRequest);
    bus.publish({ type: "app.feed_changed" });
    return json({ ok: true });
  });
  router.post("/api/app/cards/:id/hide", async request => {
    requireAutonomyUser(request);
    const body = await parseJsonBody(request);
    if (checkAppContract("app.hide_delivery.v1", body).length) throw new HttpError(400, bt("b.http.app.appApi.2"));
    const id = decodeURIComponent(new URL(request.url).pathname.split("/").at(-2)!);
    if (hideAppDelivery(active.database, id, body as AppHideDelivery, active.now?.())) bus.publish({ type: "app.feed_changed" });
    return json({ ok: true });
  });
  router.post("/api/app/cards/:id/followup", async request => {
    requireAutonomyUser(request);
    const body=await parseJsonBody(request) as {expected_updated_at?:string};
    if(!body||typeof body.expected_updated_at!=="string")throw new HttpError(400,"expected_updated_at required");
    const id=decodeURIComponent(new URL(request.url).pathname.split("/").at(-2)!);
    const plan=await followupAppDelivery(runtime,id,body.expected_updated_at);
    bus.publish({type:"app.feed_changed"});return json({ok:true,proposal_id:plan.id});
  });
  // 对话附件（2026-11-28）：multipart 的 file 字段，图片或任意文件；内容只经 /api/app/ 读，设备令牌可用。
  router.post("/api/app/uploads", async request => {
    requireAutonomyUser(request);
    const file = await request.formData().then(form => form.get("file")).catch(() => null);
    if (!(file instanceof File)) throw new HttpError(400, bt("b.http.app.appApi.3"));
    try {
      const upload = await createAttachmentUpload(active.database, active.database.path.replace(/\/[^/]+$/, ""), file);
      return json(appAttachmentView(upload), { status: 201 });
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : bt("b.http.app.appApi.4"));
    }
  });
  router.get("/api/app/uploads/:id/content", request => {
    const id = decodeURIComponent(new URL(request.url).pathname.split("/").at(-2)!);
    const upload = getUpload(active.database, id);
    if (!upload) throw new HttpError(404, bt("b.http.app.appApi.5"));
    return new Response(readFileSync(upload.storage_path), { headers: uploadContentHeaders(upload) });
  });
  router.post("/api/app/messages", async request => {
    requireAutonomyUser(request);
    const body = await parseJsonBody(request);
    if (checkAppContract("app.say.v1", body).length) throw new HttpError(400, "invalid message");
    const { text: rawText, card_ref: ref, attachments: attachmentIds } = body as AppSayRequest;
    const text = rawText.trim();
    const attachments = resolveAppAttachments(active.database, attachmentIds);
    if (!text && !attachments.length) throw new HttpError(400, "empty message");
    let referenced: { card: AppCard; context: string } | undefined;
    if (ref) {
      const item = updates.readFreshPage().items.find(row => row.type === "card" && row.card.id === ref.id);
      if (item?.type !== "card" || item.card.updated_at !== ref.updated_at) throw new HttpError(409, bt("b.http.app.appApi.6"));
      referenced = { card: item.card, context: appCardContext(item.card) };
    }
    const channelContext = [
      referenced && bt("b.http.app.appApi.7") + referenced.context,
      recentAppCardRefsContext(active.database, referenced?.card.id)
    ].filter(Boolean).join("\n") || undefined;
    // R4：手机上说的每一句话都交给玄武的主回合；要派活时由玄武调 dispatch_start 直接建任务开工。
    const turn = crypto.randomUUID();
    const db = active.database.sqlite;
    const changed = () => bus.publish({ type: "app.feed_changed" });
    const sentAt = new Date().toISOString();
    db.transaction(() => {
      db.run("insert into app_messages values(?,?,?,?)", [`${turn}:0`, "user", text, sentAt]);
      saveAppMessageAttachments(active.database, `${turn}:0`, attachments);
      if (referenced) saveAppMessageCardRef(active.database, `${turn}:0`, referenced.card, referenced.context, sentAt);
    })();
    changed();
    const replyId = `${turn}:1`;
    const replyNow = new Date().toISOString();
    const at = replyNow < sentAt ? sentAt : replyNow;
    // 本回合调用过的工具：随回复一起落库，App 折叠显示在回复上方。
    let tools: ToolActivity[] = [];
    const publishReply = (value: string) => {
      if (value || tools.length) {
        db.run("insert or replace into app_messages values(?,?,?,?)", [replyId, "xuanwu", value, at]);
        if (tools.length) saveAppMessageTools(active.database, replyId, tools);
      } else db.run("delete from app_messages where id=?", [replyId]);
      changed();
    };
    const runTurn = async (onDelta?: (delta: string) => void, onTool?: (tool: ToolActivity) => void) => {
      let partial = "";
      let timer: ReturnType<typeof setTimeout> | undefined;
      const schedule = () => { if (!timer) timer = setTimeout(() => { timer = undefined; publishReply(partial); }, 100); };
      try {
        const prompt = () => (active.conversationPrompt ?? runPiConversationPrompt)(runtime, {
          conversationId: MOBILE_CONVERSATION_ID, title: bt("b.http.app.appApi.8"), prompt: appPromptWithAttachments(text, attachments), channelContext
        }, event => {
          if (event.type === "tool") {
            tools = mergeToolActivity(tools, event.tool);
            onTool?.(event.tool);
            schedule();
            return;
          }
          if (event.type !== "assistant_text_delta") return;
          partial += event.delta;
          onDelta?.(event.delta);
          schedule();
        });
        // 玄武还在回上一句（手机、桌宠、网页共用一条对话）：等它说完再接着回这句，不报「回复中断」。
        let result: Awaited<ReturnType<typeof prompt>> | undefined;
        for (let attempt = 0; !result; attempt += 1) {
          try { result = await prompt(); }
          catch (error) {
            if (attempt >= 3 || !isPiConversationBusyError(error) || !await (active.waitForIdle ?? waitForPiConversationIdle)(MOBILE_CONVERSATION_ID)) throw error;
          }
        }
        publishReply(result.text);
        return result;
      } catch (error) {
        publishReply([partial, bt("b.http.app.appApi.9")].filter(Boolean).join("\n\n"));
        throw error;
      } finally {
        clearTimeout(timer);
      }
    };
    const wantsStream = (request.headers.get("accept") ?? "").toLowerCase().includes("text/event-stream");
    if (!wantsStream) {
      const result = await runTurn();
      return json({ ok: true, conversation_id: result.conversation_id });
    }
    // 对齐桌面端：落库后立刻返回 SSE 响应头与 accepted 事件，避免长回合被网关响应头超时切断。
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    const clearHeartbeat = () => {
      if (heartbeat) clearInterval(heartbeat);
      heartbeat = undefined;
    };
    const output = createBoundedEventStream({ signal: request.signal, onClose: clearHeartbeat });
    const send = (event: string, data: Record<string, unknown>) => {
      if (!output.closed) output.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
    };
    send("accepted", { ok: true, turn_id: turn, at });
    if (!output.closed) heartbeat = setInterval(() => output.write(": heartbeat\n\n"), 15_000);
    void runTurn(delta => send("delta", { delta }), tool => send("tool", { tool })).then(result => {
      send("completed", { ok: true, conversation_id: result.conversation_id });
    }).catch(() => {
      send("failed", { message: bt("b.http.app.appApi.9") });
    }).finally(() => {
      clearHeartbeat();
      output.close();
    });
    return new Response(output.stream, {
      status: 200,
      headers: {
        "cache-control": "no-cache, no-transform",
        "content-type": "text/event-stream; charset=utf-8",
        "x-accel-buffering": "no"
      }
    });
  });
  return continuations;
}

function appEvents(context: AppContext, request: Request, updates: AppFeedUpdates): Response {
  let unsubscribe: (() => void) | undefined;
  let previous: Map<string, AppFeedItem> | undefined;
  let status = "";
  const output = createBoundedEventStream({ signal: request.signal, onClose: () => unsubscribe?.() });
  const write = (event: AppStreamEvent) => output.write(`data: ${JSON.stringify(event)}\n\n`);
  const refresh = (readPage: () => AppFeedPage, { changed, heartbeat }: FeedNotice) => {
    if (output.closed) return;
    try {
      const token = deviceToken(request);
      if (token && !validDeviceToken(context.database, token)) { output.abort(); return; }
      markAppPresence(context.database, request, true);
      if (changed) {
        const page = readPage();
        const current = new Map(page.items.map(item => [item.id, item]));
        if (previous) {
          for (const id of previous.keys()) if (!current.has(id)) write({ type: "feed.remove", id });
          for (const item of page.items) if (JSON.stringify(item) !== JSON.stringify(previous.get(item.id))) write({ type: "feed.upsert", item });
        }
        const next = JSON.stringify(page.status);
        if (next !== status) write({ type: "status", status: page.status });
        previous = current; status = next;
      }
      // 心跳只保活和复核令牌，不触发信息流投影。
      if (heartbeat) output.write(": heartbeat\n\n");
    } catch { output.abort(); }
  };
  output.write("retry: 2000\n\n: connected\n\n");
  refresh(updates.readPage, { changed: true, heartbeat: false });
  if (!output.closed) unsubscribe = updates.subscribe(refresh);
  return new Response(output.stream, { headers: {
    "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no"
  } });
}
