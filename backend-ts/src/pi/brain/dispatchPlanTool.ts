/**
 * R4.1 / R4.2：玄武在对话里派活、改待确认卡片的两个工具。
 *
 * - dispatch_start：用户亲口让玄武把工程活交给 coding agent 时直接建任务并入队开工（用户 2026-11-19 定：
 *   不再出计划卡等点「开始」）。校验项目和执行配置沿用 validateAppPlan；开工后动态里能看进度、能中止。
 * - proposal_revise：调 applyProposalRevision，只能改该类卡片白名单里的字段（REVISABLE_PROPOSAL_FIELDS）。
 * - 都不能替用户批准；分拣与收件箱审议会话拿不到；创建时不访问数据库。
 */
import { Type, type TSchema } from "typebox";
import type { AgentToolResult, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { RunnerDatabase } from "../../db/database.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { validateAppPlan, type MobilePlan } from "../../app/appPlans.ts";
import { createIssue } from "../../db/repositories/issueCreate.ts";
import { enqueueIssue } from "../../db/repositories/issueActions.ts";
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

export type DispatchContext = { source?: string; onIssueEnqueued?: (projectID: string) => void };

export function createPiDispatchPlanTools(db: RunnerDatabase, context: DispatchContext = {}): ToolDefinition[] {
  if (isTriageSource(context.source)) return [];
  return [
    tool("dispatch_start", "Dispatch Start",
      "用户让你把工程活交给 coding agent（codex 或 claude）时用：直接建任务并开工，返回任务号。写清要做什么、范围和怎样算做完。项目不明确先问用户，不要猜。",
      planParams, (input) => startDispatch(db, input as MobilePlan, context)),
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

function startDispatch(db: RunnerDatabase, plan: MobilePlan, context: DispatchContext) {
  const { project, profile } = validateAppPlan({ database: db }, plan);
  const issue = createIssue(db, {
    title: plan.title, description: `${plan.body}\n\n验收：${plan.acceptance}`, status: "triage", project_id: project.id,
    ...(project.provider !== plan.provider && profile ? { agent_profile_id: profile.id } : {})
  });
  enqueueIssue(db, issue.id);
  context.onIssueEnqueued?.(project.id);
  recordBrainEvent(db, {
    origin: "owner_turn", kind: "dispatch_started", subjectRef: `issue:${issue.id}`, projectId: project.id,
    title: `交给 ${plan.provider}：${plan.title}`, importance: "info", detail: { issue_id: issue.id, provider: plan.provider }
  });
  return { ok: true, issue_id: issue.id, project_id: project.id,
    message: `已建任务 #${issue.id} 并开工（${plan.provider}）。用户可在动态里看进度、随时中止。` };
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
