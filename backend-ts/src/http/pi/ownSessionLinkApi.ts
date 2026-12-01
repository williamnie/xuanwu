/**
 * ADR-XW-0102 §4.3：网页「待我处理」上的会话关联卡。App 卡片走 /api/app/cards/:id/decision，两边共用这里的依赖。
 *
 * | POST /api/pi/inbox/own-session-links/:id/respond | {choice} | continue / new_issue / done / not_related |
 * | POST /api/pi/inbox/own-session-done/:id/respond | {close} | 关掉 / 留着 |
 */
import type { SessionContinuations } from "../../app/sessionContinuations.ts";
import { respondOwnSessionLink, OwnSessionLinkError, type OwnSessionLinkDeps } from "../../pi/ownSessions/ownSessionLinks.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import { resolveProposalDecision } from "../work/attentionDecisionService.ts";
import type { AppContext } from "../app/appApi.ts";
import { requireAutonomyUser } from "./piAutonomyApi.ts";
import { respondOwnSessionDone, OwnSessionDoneError } from "../../pi/ownSessions/ownSessionDone.ts";
import { createReadApiDomainHandlers } from "../readApiDomain.ts";
import { bt } from "../../i18n/text.ts";

export function ownSessionLinkDeps(context: AppContext, continuations?: SessionContinuations): OwnSessionLinkDeps {
  return {
    send: async (sessionKey, text, clientMessageId) => {
      if (!continuations) throw new Error(bt("b.http.pi.ownSessionLinkApi.1"));
      await continuations.send(sessionKey, text, clientMessageId);
    },
    approveProposal: async (proposalId, actor) => {
      const result = await resolveProposalDecision(context, proposalId, "approve", { actor });
      const failed = (result.executions ?? []).find(item => ["failed", "denied", "rejected"].includes(item.execution_status));
      if (failed) {
        const reason = typeof failed.error === "string" ? redactSensitiveText(failed.error).split("\n", 1)[0]?.slice(0, 50) : "";
        throw new HttpError(422, reason ? bt("b.http.pi.ownSessionLinkApi.2", { reason }) : bt("b.http.pi.ownSessionLinkApi.3"));
      }
    }
  };
}

export async function decideOwnSessionLink(context: AppContext, continuations: SessionContinuations | undefined, id: number, choice: string, actor: string) {
  try {
    const result = await respondOwnSessionLink(context.database, ownSessionLinkDeps(context, continuations), id, choice, actor, context.now?.());
    context.bus?.publish({ type: "app.feed_changed" });
    context.bus?.publish({ type: "attention.rule_updated" });
    return result;
  } catch (error) {
    if (error instanceof OwnSessionLinkError) throw new HttpError(error.status, error.message);
    throw error;
  }
}

export async function decideOwnSessionDone(context: AppContext, id: number, close: boolean, actor: string) {
  try {
    const result = await respondOwnSessionDone(context.database, {
      cancelIssue: async (issueId, by) => { await createReadApiDomainHandlers(context).issues.cancel(issueId, { kind: "operator", source: by, threadID: "" }); }
    }, id, close, actor, context.now?.());
    context.bus?.publish({ type: "app.feed_changed" });
    context.bus?.publish({ type: "attention.rule_updated" });
    return result;
  } catch (error) {
    if (error instanceof OwnSessionDoneError) throw new HttpError(error.status, error.message);
    throw error;
  }
}

export function registerOwnSessionLinkRoutes(router: Router, context: AppContext, continuations?: SessionContinuations): void {
  router.post("/api/pi/inbox/own-session-links/:id/respond", async request => {
    const actor = requireAutonomyUser(request);
    const body = await parseJsonBody(request) as { choice?: unknown } | null;
    if (typeof body?.choice !== "string") throw new HttpError(400, "choice is required");
    const id = Number(new URL(request.url).pathname.split("/").at(-2));
    if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, "invalid id");
    return json(await decideOwnSessionLink(context, continuations, id, body.choice, actor));
  });
  router.post("/api/pi/inbox/own-session-done/:id/respond", async request => {
    const actor = requireAutonomyUser(request);
    const body = await parseJsonBody(request) as { close?: unknown } | null;
    if (typeof body?.close !== "boolean") throw new HttpError(400, "close must be boolean");
    const id = Number(new URL(request.url).pathname.split("/").at(-2));
    if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, "invalid id");
    return json(await decideOwnSessionDone(context, id, body.close, actor));
  });
}
