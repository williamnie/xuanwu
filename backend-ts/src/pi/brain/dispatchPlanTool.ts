/**
 * R4.1 / R4.2：玄武在对话里出计划卡、改待确认卡片的两个工具。
 *
 * - dispatch_plan_propose：调现成的 createAppPlan（校验项目和执行配置），只建一个等用户点「开始」的
 *   issue.create 提案（高风险、需批准）和一行 app_plans。不建 issue、不入队、不执行命令。
 * - proposal_revise：调 applyProposalRevision，只能改该类卡片白名单里的字段（REVISABLE_PROPOSAL_FIELDS）。
 * - 都不能替用户批准；分拣与收件箱审议会话拿不到；创建时不访问数据库。
 */
import { Type, type TSchema } from "@earendil-works/pi-ai";
import type { AgentToolResult, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { RunnerDatabase } from "../../db/database.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { createAppPlan, type MobilePlan } from "../../app/appPlans.ts";
import { applyProposalRevision, REVISABLE_PROPOSAL_FIELDS } from "../../app/reviseProposal.ts";
import { formatModelVisibleToolOutput } from "../../security/promptInjectionDefense.ts";
import { isTriageSource } from "../contact/notifyUserTool.ts";
import { recordBrainEvent } from "./brainLedger.ts";
import { PI_BRAIN_WRITE_TOOL_NAMES } from "./brainToolNames.ts";

export { PI_BRAIN_WRITE_TOOL_NAMES };

const planParams = Type.Object({
  title: Type.String({ minLength: 1, maxLength: 200, description: "一句话说清要做的事" }),
  body: Type.String({ minLength: 1, maxLength: 12000, description: "要做什么、背景、范围" }),
  project_id: Type.String({ minLength: 1, description: "已存在的项目 id（用 project_list 查）" }),
  provider: Type.Union([Type.Literal("codex"), Type.Literal("claude")]),
  acceptance: Type.String({ minLength: 1, maxLength: 2000, description: "怎样算做完" })
}, { additionalProperties: false });

const reviseParams = Type.Object({
  proposal_id: Type.String({ minLength: 1, description: "要改的提案 id（feed_read 详情里的 target.id）" }),
  draft: Type.Optional(Type.String({ minLength: 1, maxLength: 12000 })),
  title: Type.Optional(Type.String({ minLength: 1, maxLength: 12000 })),
  body: Type.Optional(Type.String({ minLength: 1, maxLength: 12000 })),
  project_id: Type.Optional(Type.String({ minLength: 1 })),
  due_at: Type.Optional(Type.String({ minLength: 1, description: "带时区的 ISO 时间" })),
  skill_md: Type.Optional(Type.String({ minLength: 1, maxLength: 64000, description: "候选技能：完整的新 SKILL.md" })),
  actions_json: Type.Optional(Type.String({ minLength: 1, maxLength: 64000, description: "候选技能：完整的新 actions.json 文本" })),
  change_summary: Type.Optional(Type.String({ minLength: 1, maxLength: 1000, description: "候选技能：一句话说这次改了什么" }))
}, { additionalProperties: false });

export function createPiDispatchPlanTools(db: RunnerDatabase, context: { source?: string } = {}): ToolDefinition[] {
  if (isTriageSource(context.source)) return [];
  return [
    tool("dispatch_plan_propose", "Dispatch Plan Propose",
      "把工程活交给 coding agent（codex 或 claude）之前，出一张计划卡等用户在手机上点「开始」。只出卡，不建任务、不执行；用户点开始后才建任务并交给 coding agent。",
      planParams, (input) => proposePlan(db, input as MobilePlan)),
    tool("proposal_revise", "Proposal Revise",
      "按用户的话修改一张待确认的卡片：回复草稿只能改 draft；工程任务能改 title、body、project_id；提醒能改 title、due_at；候选技能能改 skill_md、actions_json、change_summary（给完整新内容，改完会重新校验）。不能批准或发送。",
      reviseParams, (input) => revise(db, input))
  ];
}

function tool<T extends TSchema>(name: string, label: string, description: string, parameters: T, run: (input: Record<string, any>) => Record<string, unknown>): ToolDefinition {
  return {
    name, label, description, parameters,
    async execute(_toolCallID, input) {
      let details: Record<string, unknown>;
      try { details = run((input ?? {}) as Record<string, any>); }
      catch (error) { details = { ok: false, message: error instanceof Error ? error.message : String(error) }; }
      return { content: [{ type: "text", text: formatModelVisibleToolOutput(details) }], details } satisfies AgentToolResult<unknown>;
    }
  } as ToolDefinition;
}

function proposePlan(db: RunnerDatabase, plan: MobilePlan) {
  const proposal = createAppPlan({ database: db }, plan);
  recordBrainEvent(db, {
    origin: "owner_turn", kind: "dispatch_plan_proposed", subjectRef: `proposal:${proposal.id}`, projectId: plan.project_id,
    title: `计划卡：${plan.title}`, importance: "needs_owner"
  });
  return { ok: true, proposal_id: proposal.id, message: `计划卡已生成（proposal:${proposal.id}），等用户在手机上点开始。在用户点开始之前不会执行。` };
}

const REVISE_FIELDS = ["draft", "title", "body", "project_id", "due_at", "skill_md", "actions_json", "change_summary"] as const;

function revise(db: RunnerDatabase, input: Record<string, unknown>) {
  const id = String(input.proposal_id ?? "");
  const proposal = getActionProposal(db, id);
  if (!proposal) return { ok: false, message: `没有 id 为 ${id} 的卡片` };
  if (proposal.status !== "proposed") return { ok: false, message: "这张卡片已处理，不能再改" };
  const allowed = proposal.actions.length === 1 ? REVISABLE_PROPOSAL_FIELDS[proposal.actions[0]!.type] : undefined;
  if (!allowed) return { ok: false, message: "这类卡片不能在对话里修改" };
  const patch = Object.fromEntries(REVISE_FIELDS.filter((key) => typeof input[key] === "string").map((key) => [key, input[key] as string]));
  const keys = Object.keys(patch);
  if (keys.length === 0) return { ok: false, message: `没有给要改的内容；这类卡片能改：${allowed.join("、")}` };
  if (keys.some((key) => !allowed.includes(key))) return { ok: false, message: `这类卡片只能改：${allowed.join("、")}` };
  applyProposalRevision(db, id, patch, proposal.updated_at);
  recordBrainEvent(db, {
    origin: "owner_turn", kind: "proposal_revised", subjectRef: `proposal:${id}`,
    title: `按用户的话改了卡片：${proposal.summary}`, detail: { fields: keys }
  });
  return { ok: true, message: `已修改：${keys.join("、")}。卡片仍等用户确认。` };
}
