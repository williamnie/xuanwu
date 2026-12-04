/** ADR-XW-0103 §7.3 确认卡：网页 POST /api/pi/inbox/precedent-asks/:id/respond {choice}；App 走 /api/app/cards/:id/decision。 */
import { PrecedentAskError, respondPrecedentAsk } from "../../pi/precedents/precedentAsk.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { bt } from "../../i18n/text.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import type { AppContext } from "../app/appApi.ts";
import { createReadApiDomainHandlers } from "../readApiDomain.ts";
import { ownSessionLinkDeps } from "./ownSessionLinkApi.ts";
import { requireAutonomyUser } from "./piAutonomyApi.ts";

/** 网页和手机同时点时，只认先到的那次。 */
const answering = new Set<number>();

export async function decidePrecedentAsk(context: AppContext, id: number, choice: string, actor: string) {
  if (answering.has(id)) throw new HttpError(409, bt("b.pi.precedents.ask.answered"));
  answering.add(id);
  try {
    return await respondPrecedentAsk(context.database, {
      approveProposal: async (proposalId, by, start) => {
        await ownSessionLinkDeps(context).approveProposal(proposalId, by);
        const action = getActionProposal(context.database, proposalId)?.actions[0];
        const issueId = action?.type === "issue.create" ? Number(action.result?.id ?? 0) : 0;
        if (issueId > 0 && start) await createReadApiDomainHandlers(context).issues.enqueue(issueId, {}, { kind: "operator", source: by, threadID: "" });
        return issueId;
      }
    }, id, choice, actor, context.now?.());
  } catch (error) {
    if (error instanceof PrecedentAskError) throw new HttpError(error.status, error.message);
    throw error;
  } finally {
    answering.delete(id);
    context.bus?.publish({ type: "app.feed_changed" });
    context.bus?.publish({ type: "attention.rule_updated" });
  }
}

export function registerPrecedentAskRoutes(router: Router, context: AppContext): void {
  router.post("/api/pi/inbox/precedent-asks/:id/respond", async (request) => {
    const actor = requireAutonomyUser(request);
    const body = await parseJsonBody(request) as { choice?: unknown } | null;
    if (typeof body?.choice !== "string") throw new HttpError(400, "choice is required");
    const id = Number(new URL(request.url).pathname.split("/").at(-2));
    if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, "invalid id");
    return json(await decidePrecedentAsk(context, id, body.choice, actor));
  });
}
