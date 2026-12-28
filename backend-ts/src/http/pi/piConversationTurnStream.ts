import { compactIfNewDay } from "../../pi/runtime/dailyCompaction.ts";
import { recordOwnerMemoryTurn } from "../../pi/memory/memoryExtractSources.ts";
import { objectBody as parseObjectBody } from "./piReportsApi.ts";
import { writeResponse, pathPart } from "./piApi.ts";
import { syncAppNoticesIntoSession } from "../../app/appNoticeSessionSync.ts";
import { absorbActionResults, continueActionResults } from "./piConversationActionResults.ts";
import { MOBILE_CONVERSATION_ID } from "../../pi/brain/brainPromptSection.ts";
import { type PiConversationContext, type PiConversationTurnResult, type PiConversationTurn, piConversationListResponse, piConversationCreateResponse, piConversationResponse, persistPiSessionIndex, requireConversationAgent, PI_SESSION_PROVIDER, preparePiConversationTurn, piConversationTurnResult, touchPiConversation, piTurnEventBase } from "./piConversationApi.ts";
import { passHeldReply, settleHeldReply, stopCalledOffWork } from "./piConversationOwnerStop.ts";
import { resetPiConversationSession } from "./piConversationReset.ts";
import { MAX_LATE_STEER_ROUNDS } from "./piConversationSteer.ts";
import { PI_TURN_HEARTBEAT_MS, activePiRuns, lastAssistantErrorMessage, recordActivePiTurnEvent } from "./piConversationView.ts";
import { cleanString } from "../../util/values.ts";
import type { ImConversationPromptProjection } from "../../integrations/im/imConversationContext.ts";
import type { Router } from "../router.ts";
import { piTurnSessionEvent, publishPiSessionEvent, type PiTurnSessionEvent } from "./piSessionEvents.ts";
import { piConversationPromptImages, piConversationPromptWithFiles } from "./piConversationImages.ts";
import { HttpError } from "../errors.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { getPiConversation, updatePiConversation, type PiConversation } from "../../db/repositories/pi.ts";
import { failImContextProjectionReservation, markImContextProjectionPresented } from "../../db/repositories/imContextLifecycle.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { createBoundedEventStream } from "../boundedEventStream.ts";

export function registerPiConversationRoutes(router: Router, context: PiConversationContext): void {
  router.get("/api/pi/conversations", (request) => piConversationListResponse(context, request));
  router.post("/api/pi/conversations", async (request) => piConversationCreateResponse(context, request));
  router.get("/api/pi/conversations/:id", (request) => piConversationResponse(context, request));
  router.post("/api/pi/conversations/:id/messages", async (request) => piConversationMessageResponse(context, request));
  router.post("/api/pi/conversations/:id/interrupt", (request) => piConversationInterruptResponse(context, request));
  router.post("/api/pi/conversations/:id/reset", (request) =>
    writeResponse(() => resetPiConversationSession(context.database, pathPart(request, "conversations"))));
}

export async function piConversationMessageResponse(context: PiConversationContext, request: Request): Promise<Response> {
  const body = await parseObjectBody(request);
  const id = pathPart(request, "conversations");
  try {
    const turn = await preparePiConversationTurn(context, id, body);
    const mirror = id === MOBILE_CONVERSATION_ID ? mirrorWebTurnToApp(context, cleanString(body.prompt)) : undefined;
    return piConversationTurnStreamResponse(context, turn, request.signal, mirror);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error instanceof Error) throw new HttpError(400, error.message);
    throw error;
  }
}

/**
 * 网页上对手机那条会话（xuanwu-mobile）说的话，也写进手机信息流（app_messages），
 * 否则手机上看不到网页这边的来回，两边又对不上。id 沿用手机回合的 `<uuid>:0/1` 形状，不会被当成主动消息再补进会话。
 */
function mirrorWebTurnToApp(context: PiConversationContext, prompt: string): (text: string) => void {
  const turn = crypto.randomUUID();
  const db = context.database.sqlite;
  const changed = () => context.bus?.publish({ type: "app.feed_changed" });
  if (prompt !== "") {
    db.run("insert or ignore into app_messages values(?,?,?,?)", [`${turn}:0`, "user", prompt, new Date().toISOString()]);
    changed();
  }
  return (text) => {
    if (text.trim() === "") return;
    db.run("insert or replace into app_messages values(?,?,?,?)", [`${turn}:1`, "xuanwu", text, new Date().toISOString()]);
    changed();
  };
}

export async function piConversationInterruptResponse(context: PiConversationContext, request: Request): Promise<Response> {
  const id = pathPart(request, "conversations");
  return writeResponse(() => interruptPiConversation(context, id));
}

export async function sendPiConversationMessage(
  context: PiConversationContext,
  id: string,
  body: Record<string, unknown>,
  trusted: { actionResults?: boolean; channelContext?: string; channelContextProjection?: ImConversationPromptProjection; continuationContext?: string; targetIssueId?: number } = {},
  onEvent?: (event: PiTurnSessionEvent) => void
): Promise<PiConversationTurnResult> {
  const turn = await preparePiConversationTurn(context, id, body, trusted);
  return executePiConversationTurn(context, turn, onEvent);
}

export async function executePiConversationTurn(
  context: PiConversationContext,
  turn: PiConversationTurn,
  onEvent?: (event: PiTurnSessionEvent) => void
): Promise<PiConversationTurnResult> {
  const { conversation, prompt, runtime } = turn;
  let unsubscribe = () => {};
  let contextPresented = false;
  try {
    if (conversation.id === MOBILE_CONVERSATION_ID) {
      // 手机对话里玄武主动发的消息（任务做完等）不经过回合，先补进会话，模型和网页转录才对得上。
      try {
        await syncAppNoticesIntoSession(context.database, runtime.session);
      } catch (error) {
        console.warn("[app-notice] failed to sync app notices into session:",
          redactSensitiveText(error instanceof Error ? error.message : String(error)));
      }
    }
    if (!turn.actionResults) await absorbActionResults(context.database, conversation.id, runtime.session);
    unsubscribe = runtime.session.subscribe((event) => {
      if (!contextPresented && event.type === "agent_start" && turn.contextReservation) {
        try {
          markImContextProjectionPresented(context.database, turn.contextReservation);
          contextPresented = true;
        } catch (error) {
          console.warn("[pi-context] failed to present projection binding:",
            redactSensitiveText(error instanceof Error ? error.message : String(error)));
        }
      }
      if (!passHeldReply(runtime.session, event)) return;
      const streamEvent = piTurnSessionEvent(event);
      recordActivePiTurnEvent(conversation.id, streamEvent);
      publishPiSessionEvent(context.bus, conversation, event, turn.turnID);
      if (streamEvent) onEvent?.(streamEvent);
    });
    // 新的一天第一次说话：先把之前的对话压成摘要（pi/runtime/dailyCompaction.ts）。
    await compactIfNewDay(runtime.session);
    await stopCalledOffWork(context, turn);
    if (turn.actionResults) {
      if (!await continueActionResults(context.database, conversation.id, runtime.session)) {
        return { ...piConversationTurnResult(turn), status: "completed", text: "" };
      }
    }
    else await runtime.session.prompt(piConversationPromptWithFiles(context.database, prompt), {
      expandPromptTemplates: false,
      images: piConversationPromptImages(context.database, prompt),
      preflightResult: (success) => {
        if (!success && turn.contextReservation && !contextPresented) {
          failImContextProjectionReservation(context.database, turn.contextReservation, "prompt_preflight_rejected");
        }
      },
      source: "rpc"
    });
    await absorbLateSteers(conversation.id, runtime.session);
    const settled = await settleHeldReply(context, runtime.session);
    if (settled !== null) {
      const shown: PiTurnSessionEvent = { type: "assistant_text_delta", delta: settled };
      recordActivePiTurnEvent(conversation.id, shown);
      onEvent?.(shown);
    }
    const result = { ...piConversationTurnResult(turn), ...(settled === null ? {} : { text: settled }) };
    if (turn.ownerMemorySource) {
      try {
        recordOwnerMemoryTurn(context.database, turn.turnID, turn.ownerMemorySource.projectId, prompt, result.text);
      } catch {
        console.warn("[pi-memory] owner conversation evidence unavailable");
      }
    }
    return result;
  } finally {
    if (turn.contextReservation && !contextPresented) {
      failImContextProjectionReservation(context.database, turn.contextReservation, "turn_not_presented");
    }
    try {
      const latestConversation = getPiConversation(context.database, conversation.id) ?? conversation;
      persistPiSessionIndex(context.database, touchPiConversation(context.database, latestConversation));
    } finally {
      const active = activePiRuns.get(conversation.id);
      if (active?.session === runtime.session) {
        active.acceptingSteer = false;
        activePiRuns.delete(conversation.id);
      }
      try {
        unsubscribe();
      } finally {
        runtime.dispose();
      }
    }
  }
}

/**
 * Messages steered after the agent's last model call are still queued when
 * `prompt()` resolves. Deliver them inside the same turn so the turn's reply
 * covers every message it accepted, then stop accepting new steers.
 */
export async function absorbLateSteers(conversationID: string, session: PiConversationTurn["runtime"]["session"]): Promise<void> {
  const active = activePiRuns.get(conversationID);
  if (!active || active.session !== session) return;
  try {
    for (let round = 0; ; round += 1) {
      while (active.steers.size > 0) await Promise.allSettled([...active.steers]);
      // No await between settling and this check, so nothing new can slip in.
      if (round >= MAX_LATE_STEER_ROUNDS) active.acceptingSteer = false;
      if (session.pendingMessageCount === 0) return;
      const queued = session.clearQueue();
      const text = [...queued.steering, ...queued.followUp].join("\n\n").trim();
      if (text === "") return;
      await session.prompt(text, { expandPromptTemplates: false, source: "rpc" });
      if (!active.acceptingSteer) return;
    }
  } finally {
    active.acceptingSteer = false;
  }
}

export function piConversationTurnStreamResponse(
  context: PiConversationContext,
  turn: PiConversationTurn,
  signal?: AbortSignal,
  onReply?: (text: string) => void
): Response {
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const output = createBoundedEventStream({ signal, onClose: clearHeartbeat });
  enqueuePiTurnEvent("accepted", piTurnEventBase(turn, { status: "accepted" }));
  if (!output.closed) heartbeat = setInterval(() => output.write(": heartbeat\n\n"), PI_TURN_HEARTBEAT_MS);
  void executePiConversationTurn(context, turn, (event) => {
    if (event.type === "start") {
      enqueuePiTurnEvent("start", piTurnEventBase(turn, { status: "running" }));
      return;
    }
    if (event.type === "tool") {
      enqueuePiTurnEvent("tool", piTurnEventBase(turn, { tool: event.tool }));
      return;
    }
    enqueuePiTurnEvent("assistant_text_delta", piTurnEventBase(turn, {
      delta: event.delta,
      text: event.delta
    }));
  }).then((result) => {
    try {
      onReply?.(result.text);
    } catch (error) {
      console.warn("[app-notice] failed to mirror web turn into app:",
        redactSensitiveText(error instanceof Error ? error.message : String(error)));
    }
    if (result.status === "completed") {
      enqueuePiTurnEvent("completed", result);
    } else {
      enqueuePiTurnEvent("failed", {
        ...result,
        error: piConversationTurnError(turn.runtime.session)
      });
    }
  }).catch((error) => {
    enqueuePiTurnEvent("failed", {
      ...piConversationTurnResult(turn),
      error: {
        code: "runtime_error",
        message: redactSensitiveText(error instanceof Error ? error.message : String(error))
      },
      status: "failed"
    });
  }).finally(() => output.close());

  function enqueuePiTurnEvent(event: string, data: Record<string, unknown>): void {
    if (!output.closed) output.write(`id: ${turn.turnID}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  function clearHeartbeat(): void {
    if (heartbeat) clearInterval(heartbeat);
    heartbeat = undefined;
  }

  return new Response(output.stream, {
    status: 201,
    headers: {
      "cache-control": "no-cache, no-transform",
      "content-type": "text/event-stream; charset=utf-8",
      "x-accel-buffering": "no"
    }
  });
}

export function piConversationTurnError(session: AgentSession): { code: string; message: string } {
  const message = session.state.errorMessage || lastAssistantErrorMessage(session);
  return {
    code: message === "Request was aborted" ? "interrupted" : "provider_error",
    message: redactSensitiveText(message)
  };
}

export async function resetConversationProjectRuntime(
  context: PiConversationContext,
  conversation: PiConversation
): Promise<PiConversation> {
  const { createOrRestorePiRuntime } = await import("./piRuntime.ts");
  const runtime = await createOrRestorePiRuntime(context.database, {
    agent: requireConversationAgent(context.database, conversation),
    bus: context.bus,
    conversationID: conversation.id,
    promptProfile: "chat"
  });
  const reset = updatePiConversation(context.database, conversation.id, {
    pi_session_id: runtime.piSessionId,
    project_id: "",
    session_file: runtime.sessionFile
  });
  persistPiSessionIndex(context.database, reset);
  clearPiSessionProjectIndex(context.database, reset.pi_session_id);
  return reset;
}

export async function interruptPiConversation(context: PiConversationContext, id: string) {
  const active = activePiRuns.get(id);
  if (!active) return { interrupted: false };
  await active.session.abort();
  return { interrupted: true, conversation_id: id, pi_session_id: active.session.sessionId };
}

export function clearPiSessionProjectIndex(db: RunnerDatabase, providerSessionID: string): void {
  const sessionID = cleanString(providerSessionID);
  if (sessionID === "") return;
  db.sqlite.run(
    "update agent_sessions set project_id='' where provider=? and provider_session_id=?",
    [PI_SESSION_PROVIDER, sessionID]
  );
}
