/** ADR-XW-0103 §7.3 确认卡：网页 POST /api/pi/inbox/precedent-asks/:id/respond {choice}；App 走 /api/app/cards/:id/decision。 */
import { updateIssue } from "../../db/repositories/issueUpdate.ts";
import { PrecedentAskError, respondPrecedentAsk, type PrecedentAskDeps } from "../../pi/precedents/precedentAsk.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { ensureChatAutonomyRule, inboxAutonomyCategory } from "../../pi/actions/inboxAutonomy.ts";
import { approveAndExecuteActionProposal } from "./piActionProposalExecution.ts";
import { INBOX_AUTONOMY_ACTOR } from "./piInboxAutonomyExecution.ts";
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
  return await withAskLock(context, id, () => respondPrecedentAsk(context.database, precedentAskDeps(context), id, choice, actor, context.now?.()));
}

export function precedentAskDeps(context: AppContext): PrecedentAskDeps {
  return {
    approveProposal: async (proposalId, by, start) => {
      await ownSessionLinkDeps(context).approveProposal(proposalId, by);
      const action = getActionProposal(context.database, proposalId)?.actions[0];
      const issueId = action?.type === "issue.create" ? Number(action.result?.id ?? 0) : 0;
      if (issueId > 0 && start) await createReadApiDomainHandlers(context).issues.enqueue(issueId, {}, { kind: "operator", source: by, threadID: "" });
      return issueId;
    }
  };
}

/** 按强设定自动做：走自动执行那条路，不算用户批准过一次，也不推高放权计数。 */
export function standingAskDeps(context: AppContext): PrecedentAskDeps {
  const db = context.database;
  return {
    approveProposal: async (proposalId, by, _start, options) => {
      const proposal = getActionProposal(db, proposalId), category = proposal && inboxAutonomyCategory(db, proposal, proposal.actions[0]!);
      if (!proposal || !category) throw new Error("standing proposal is unavailable");
      const result = await approveAndExecuteActionProposal(context, {
        actor: INBOX_AUTONOMY_ACTOR, proposalID: proposalId, autonomy: { ruleId: ensureChatAutonomyRule(db, category).id, category }
      });
      const issueId = Number(result.actions[0]?.result?.id ?? 0);
      if (issueId <= 0) throw new Error(`standing proposal ended as ${result.executions[0]?.execution_status ?? "unknown"}`);
      // 入队前挂好依赖：同类任务还在跑时，这个等它完成再开跑，不在同一个分支上并行。
      if (options?.dependsOn?.length) updateIssue(db, issueId, { depends_on_issue_ids: options.dependsOn });
      await createReadApiDomainHandlers(context).issues.enqueue(issueId, {}, { kind: "operator", source: by, threadID: "" });
      return issueId;
    }
  };
}

export async function withAskLock<T>(context: AppContext, id: number, work: () => Promise<T>): Promise<T> {
  if (answering.has(id)) throw new HttpError(409, bt("b.pi.precedents.ask.answered"));
  answering.add(id);
  try {
    return await work();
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
