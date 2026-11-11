import type { AppContext } from "../http/app/appApi.ts";
import { listProjects, getProject } from "../db/repositories/projects.ts";
import { listAgentProfiles } from "../db/repositories/agentProfiles.ts";
import { createActionProposal } from "../db/repositories/pi/actionProposals.ts";
import { createBrainModel } from "../pi/brain/brainModel.ts";
import { HttpError } from "../http/errors.ts";
export type MobilePlan = {
  title: string;
  body: string;
  project_id: string;
  provider: "codex" | "claude";
  acceptance: string;
};
export function validateAppPlan(context: AppContext, plan: MobilePlan) {
  if (typeof plan.project_id !== "string") throw new HttpError(400, "计划需要一个已存在的项目");
  const db = context.database,
    project = getProject(db, plan.project_id);
  if (!project) throw new HttpError(400, "计划需要一个已存在的项目");
  if (
    !["codex", "claude"].includes(plan.provider) ||
    ![plan.title, plan.body, plan.acceptance].every((v) => typeof v === "string" && v.trim() && v.length <= 12000)
  )
    throw new HttpError(400, "invalid plan");
  const profile = listAgentProfiles(db).find((p) => p.provider === plan.provider);
  if (project.provider !== plan.provider && !profile)
    throw new HttpError(409, `请先在桌面配置 ${plan.provider} 执行配置`);
  return { project, profile };
}
export function createAppPlan(context: AppContext, plan: MobilePlan, followup = false) {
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
              body: `${plan.body}\n\n验收：${plan.acceptance}`,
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
export async function planMobileMessage(context: AppContext, text: string): Promise<string | null> {
  const db = context.database;
  const previous = db.sqlite.query<{ text: string }, []>("select text from app_chat_plan where id=1").get()?.text;
  if (
    !previous &&
    !(/codex|claude/i.test(text) && /让|请|派|修|优化|实现|开发|做|任务|build|fix|implement/i.test(text))
  )
    return null;
  const prompt = previous ? `${previous}\n用户补充：${text}` : text;
  const result = await (context.planModel ?? createBrainModel(db, "mobile_plan"))({
    systemPrompt:
      "你是玄武，只拟计划，不执行。根据用户请求和现有项目输出 JSON：kind=plan 或 question 或 cancel。plan 包含 title,body,project_id,provider(codex/claude),acceptance。项目不明确时输出 question 字符串。不要猜项目，不得执行命令、合并或部署。",
    userPrompt: JSON.stringify({
      request: prompt,
      projects: listProjects(db).map((p) => ({ id: p.id, name: p.name, provider: p.provider })),
    }),
    schemaId: "app.plan.v1",
    schema: { type: "object" },
    attempt: 1,
    signal: AbortSignal.timeout(120_000),
  });
  let value: Record<string, unknown>;
  try {
    value = typeof result.output === "string" ? JSON.parse(result.output) : (result.output as Record<string, unknown>);
  } catch {
    throw new HttpError(502, "玄武未能生成计划，请重试");
  }
  if (value?.kind === "cancel") {
    db.sqlite.run("delete from app_chat_plan where id=1");
    return "好，先不派这件事。";
  }
  if (value?.kind === "question" && typeof value.question === "string") {
    db.sqlite.run("insert into app_chat_plan values(1,?) on conflict(id) do update set text=excluded.text", [
      prompt.slice(-12000),
    ]);
    return value.question.slice(0, 2000);
  }
  if (value?.kind !== "plan") throw new HttpError(502, "玄武未能生成计划，请重试");
  createAppPlan(context, value as unknown as MobilePlan);
  db.sqlite.run("delete from app_chat_plan where id=1");
  return "好，计划准备好了。点开始后交给 coding agent，做完再请你验收。";
}
