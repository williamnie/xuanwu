import type { AppContext } from "./appApi.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { createAppPlan, validateAppPlan, type MobilePlan } from "../../app/appPlans.ts";
import { getIssue } from "../../db/repositories/issues.ts";
import { getStoredHandoff } from "../../db/repositories/handoffs.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { decideAppCard } from "./appDecisions.ts";
import { HttpError } from "../errors.ts";
import { bt } from "../../i18n/text.ts";
export async function followupAppDelivery(context: AppContext, id: string, expected: string) {
  const db = context.database,
    feed = projectAppFeed(db),
    item = feed.page.items.find((i) => i.id === id),
    target = feed.targets.get(id);
  if (!item || item.type !== "card" || !item.card.followup_available || !target)
    throw new HttpError(404, "delivery not available");
  if (item.card.updated_at !== expected) throw new HttpError(409, "delivery changed");
  const issueID = target.issueId ?? (target.kind === "handoff" ? getStoredHandoff(db, target.id)?.issue_id : undefined);
  const issue = issueID ? getIssue(db, issueID) : null;
  if (!issue) throw new HttpError(404, "delivery issue not found");
  const existing = db.sqlite
    .query<{ proposal_id: string }, [number]>("select proposal_id from app_followups where issue_id=?")
    .get(issue.id);
  if (existing) {
    const proposal = getActionProposal(db, existing.proposal_id);
    if (proposal) return proposal;
    throw new HttpError(409, bt("b.http.app.appFollowup.1"));
  }
  const plan: MobilePlan = {
    title: bt("b.http.app.appFollowup.2", { title: issue.title }),
    body: bt("b.http.app.appFollowup.3", { id: issue.id }),
    project_id: issue.project_id,
    provider: "codex",
    acceptance: bt("b.http.app.appFollowup.4"),
  };
  validateAppPlan(context, plan);
  db.sqlite.run("insert into app_followups values(?,'')", [issue.id]);
  try {
    if (target.kind === "review")
      await decideAppCard(context, id, { decision: "approve", expected_updated_at: expected });
  } catch (error) {
    db.sqlite.run("delete from app_followups where issue_id=?", [issue.id]);
    throw error;
  }
  return db
    .transaction(() => {
      const proposal = createAppPlan(context, plan, true);
      db.sqlite.run("update app_followups set proposal_id=? where issue_id=?", [proposal.id, issue.id]);
      return proposal;
    })
    .immediate();
}
