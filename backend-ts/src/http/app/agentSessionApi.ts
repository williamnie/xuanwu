import type { SessionContinuations } from "../../app/sessionContinuations.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import type { EventBus } from "../../events/bus.ts";
import { checkAppContract } from "../../app/appContract.ts";
import { listRecentAgentSessions, readAgentSession, markAgentSessionSeen, recordAgentSessionReport, validAgentSessionReport } from "../../app/externalAgentSessions.ts";
import { homeAgentSessionCards, linkedContinuationCards } from "../../app/linkedSessionContinuations.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import { requireAutonomyUser } from "../pi/piAutonomyApi.ts";
import { createDeviceToken, deviceToken, scopedDevice } from "./deviceTokens.ts";
import { bt } from "../../i18n/text.ts";

export const AGENT_REPORT_PATH = "/api/agent-sessions/report";
const noStore = (value: unknown) => json(value, { headers: { "cache-control": "no-store" } });

/** ADR-XW-0099 2.11: dev-machine hooks report desktop claude / codex sessions; the phone reads them. */
export function registerAgentSessionRoutes(router: Router, db: RunnerDatabase, bus: EventBus, now?: () => Date, continuations?: SessionContinuations): void {
  // Desktop-authenticated: mint a token that can only write reports. Revoked like any paired device.
  router.post("/api/agent-sessions/tokens", async request => {
    requireAutonomyUser(request);
    const body = await parseJsonBody(request) as Record<string, unknown> | null;
    const machine = typeof body?.machine === "string" ? body.machine.trim().slice(0, 60) : "";
    if (!machine) throw new HttpError(400, "machine name is required");
    const result = createDeviceToken(db, bt("b.http.app.agentSessionApi.1", { machine }), "agent_report");
    return noStore({ ...result, shown_once: true });
  });
  router.post(AGENT_REPORT_PATH, async request => {
    const token = deviceToken(request);
    const device = token ? scopedDevice(db, token) : null;
    if (!device || device.scope !== "agent_report") throw new HttpError(403, "agent report token required");
    const body = await parseJsonBody(request);
    const reports = Array.isArray(body) ? body : [body];
    if (reports.length > 200 || !reports.every(validAgentSessionReport)) throw new HttpError(400, "invalid agent session report");
    for (const report of reports) recordAgentSessionReport(db, device.id, report, now?.());
    bus.publish({ type: "app.feed_changed" });
    bus.publish({ type: "agent_session.changed" });
    return noStore({ ok: true, accepted: reports.length });
  });
  const submitMessage = async (request: Request) => {
    if (!continuations) throw new HttpError(409, bt("b.http.app.agentSessionApi.2"));
    const body = await parseJsonBody(request) as { text?: unknown; client_message_id?: unknown } | null;
    if (!body || Object.keys(body).some(key => !["text", "client_message_id"].includes(key)) || typeof body.text !== "string" || !body.text.trim() || body.text.length > 4000 || typeof body.client_message_id !== "string" || !/^[A-Za-z0-9_-]{8,100}$/.test(body.client_message_id)) throw new HttpError(400, "invalid session message");
    const id = decodeURIComponent(new URL(request.url).pathname.split("/").at(-2)!);
    return noStore(await continuations.send(id, body.text, body.client_message_id));
  };
  const detail = async (request: Request) => {
    const id = decodeURIComponent(new URL(request.url).pathname.split("/").at(-1)!);
    await continuations?.refresh(id);
    const session = readAgentSession(db, id);
    if (!session) throw new HttpError(404, "session not found");
    if (continuations) {
      session.continuation = await continuations.capability(id);
      session.messages = continuations.messages(id);
    }
    const errors = checkAppContract("app.agent_session.v1", session);
    if (errors.length) throw new HttpError(500, `agent session contract: ${errors[0]}`);
    return noStore(session);
  };
  router.post("/api/app/agent-sessions/:id/messages", async request => {
    const token = deviceToken(request);
    const device = token ? scopedDevice(db, token) : null;
    if (device?.scope !== "app") throw new HttpError(403, "paired app device required");
    return submitMessage(request);
  });
  router.get("/api/app/agent-sessions", () => {
    const list = listRecentAgentSessions(db);
    const errors = checkAppContract("app.agent_session_list.v1", list);
    if (errors.length) throw new HttpError(500, `agent session list contract: ${errors[0]}`);
    return noStore(list);
  });
  router.get("/api/app/agent-sessions/:id", detail);
  // Desktop routes retain desktop authentication; no device scope is broadened.
  // 网页首页「你的会话」：不算要你拍板，也不计数（2026-12-02）。
  router.get("/api/agent-sessions", request => { requireAutonomyUser(request); return noStore({ sessions: homeAgentSessionCards(db, now?.()) }); });
  // 网页任务页「我的会话」：最近的全部会话（和手机的列表同一份），不只是在问你的（2026-12-07）。必须排在 :id 前面。
  router.get("/api/agent-sessions/recent", request => { requireAutonomyUser(request); return noStore(listRecentAgentSessions(db)); });
  router.get("/api/agent-sessions/:id", request => { requireAutonomyUser(request); return detail(request); });
  router.post("/api/agent-sessions/:id/messages", request => { requireAutonomyUser(request); return submitMessage(request); });
  // 网页会话页回答 agent 的原生授权（App / 桌宠走加急卡 /api/app/cards/:id/decision）：只认这条续聊眼下在等的那条。
  router.post("/api/agent-sessions/:id/approvals", async request => {
    requireAutonomyUser(request);
    if (!continuations) throw new HttpError(409, bt("b.http.app.agentSessionApi.2"));
    const id = decodeURIComponent(new URL(request.url).pathname.split("/").at(-2)!);
    const body = await parseJsonBody(request) as { message_id?: unknown; approval_id?: unknown; option?: unknown } | null;
    if (!body || Object.keys(body).some(key => !["message_id", "approval_id", "option"].includes(key))
      || typeof body.message_id !== "string" || typeof body.approval_id !== "string" || typeof body.option !== "string") throw new HttpError(400, "invalid approval answer");
    if (!continuations.messages(id).some(message => message.message_id === body.message_id)) throw new HttpError(404, "session message not found");
    await continuations.approve(body.message_id, body.approval_id, body.option);
    bus.publish({ type: "app.feed_changed" });
    bus.publish({ type: "agent_session.changed" });
    return noStore({ ok: true });
  });
  router.post("/api/agent-sessions/:id/seen", async request => {
    requireAutonomyUser(request);
    const id = decodeURIComponent(new URL(request.url).pathname.split("/").at(-2)!);
    const body = await parseJsonBody(request) as { expected_updated_at?: unknown } | null;
    if (!body || Object.keys(body).some(key => key !== "expected_updated_at") || typeof body.expected_updated_at !== "string") throw new HttpError(400, "expected session revision required");
    db.transaction(() => {
      const current = db.sqlite.query<{last_turn_at:string;last_prompt_at:string},[string]>("select last_turn_at,last_prompt_at from external_agent_sessions where id=?").get(id);
      if (!current) throw new HttpError(404, "session not found");
      // 玄武转进去的续聊卡（没送进 / 跑完了）按卡上的时间核对，见 linkedSessionContinuations.ts。
      const linked = linkedContinuationCards(db, now?.()).find(item => item.key === id)?.card;
      const linkedSeen = linked?.secondary.length && linked.updated_at === body.expected_updated_at;
      if (!linkedSeen && (current.last_turn_at !== body.expected_updated_at || current.last_prompt_at >= current.last_turn_at)) throw new HttpError(409, bt("b.http.app.agentSessionApi.3"));
      markAgentSessionSeen(db, id, now?.());
    }).immediate();
    bus.publish({ type: "app.feed_changed" });
    bus.publish({ type: "agent_session.changed" });
    return noStore({ ok: true });
  });
}
