import type { AppContext } from "./appApi.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { createAppPlan, validateAppPlan, type MobilePlan } from "../../app/appPlans.ts";
import { getIssue } from "../../db/repositories/issues.ts";
import { getStoredHandoff } from "../../db/repositories/handoffs.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { decideAppCard } from "./appDecisions.ts";
import { HttpError } from "../errors.ts";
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
    throw new HttpError(409, "验收部署计划正在处理，请刷新；若服务曾中断请在桌面确认");
  }
  const plan: MobilePlan = {
    title: `合并部署到 dev：${issue.title}`,
    body: `检查任务 #${issue.id} 的交付。只在 coding agent 的工作区里合并并部署到 dev，验证后汇报；不部署生产。`,
    project_id: issue.project_id,
    provider: "codex",
    acceptance: "dev 部署成功，验证通过，报告提交与部署结果",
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
