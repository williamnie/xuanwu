import type { RunnerDatabase } from "../db/database.ts";
import { getProject } from "../db/repositories/projects.ts";
import { listAgentProfiles } from "../db/repositories/agentProfiles.ts";
import { createActionProposal } from "../db/repositories/pi/actionProposals.ts";
import { HttpError } from "../http/errors.ts";
import { bt } from "../i18n/text.ts";
export type MobilePlan = {
  title: string;
  body: string;
  project_id: string;
  provider: "codex" | "claude";
  acceptance: string;
};
/** 只用到数据库：手机交付后的部署计划与按技能办的派活共用；dispatch_start 复用其中的校验。 */
type PlanContext = { database: RunnerDatabase };
export function validateAppPlan(context: PlanContext, plan: MobilePlan) {
  if (typeof plan.project_id !== "string") throw new HttpError(400, bt("b.app.appPlans.1"));
  const db = context.database,
    project = getProject(db, plan.project_id);
  if (!project) throw new HttpError(400, bt("b.app.appPlans.1"));
  if (
    !["codex", "claude"].includes(plan.provider) ||
    ![plan.title, plan.body, plan.acceptance].every((v) => typeof v === "string" && v.trim() && v.length <= 12000)
  )
    throw new HttpError(400, "invalid plan");
  const profile = listAgentProfiles(db).find((p) => p.provider === plan.provider);
  if (project.provider !== plan.provider && !profile)
    throw new HttpError(409, bt("b.app.appPlans.2", { provider: plan.provider }));
  return { project, profile };
}
export function createAppPlan(context: PlanContext, plan: MobilePlan, followup = false) {
  const db = context.database,
    { project, profile } = validateAppPlan(context, plan);
  const id = `mobile-plan-${crypto.randomUUID()}`;
  return db
    .transaction(() => {
      const proposal = createActionProposal(db, {
        id,
        skill_run_id: "mobile-dispatch",
        source_item_ids: ["app:conversation"],
        summary: plan.title,
        status: "proposed",
        actions: [
          {
            id: `${id}:create`,
            type: "issue.create",
            risk: "high",
            requires_approval: true,
            payload: {
              title: plan.title,
              body: bt("b.app.appPlans.3", { body: plan.body, acceptance: plan.acceptance }),
              status: "triage",
              project_id: project.id,
              ...(project.provider !== plan.provider && profile ? { agent_profile_id: profile.id } : {}),
            },
          },
        ],
      });
      db.sqlite.run("insert into app_plans(proposal_id,provider,acceptance,followup) values(?,?,?,?)", [
        id,
        plan.provider,
        plan.acceptance,
        Number(followup),
      ]);
      return proposal;
    })
    .immediate();
}
