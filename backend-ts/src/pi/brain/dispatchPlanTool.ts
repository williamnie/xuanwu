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
import { attachOwnerDispatch, type OwnerTurnContext } from "../matters/ownerMatterTools.ts";
import { ERRAND_BRIEF, ensureErrandsProject } from "../matters/errandsProject.ts";
import { needsOwnerGoAhead, proposeEntrustedIssue } from "../matters/entrustedMatter.ts";
import { matterIdOfConversation } from "../matters/matterSessionStore.ts";
import { resolveMatterId } from "../matters/matterStore.ts";
import { bt } from "../../i18n/text.ts";

export { PI_BRAIN_WRITE_TOOL_NAMES };

const planParams = () => (Type.Object({
  title: Type.String({ minLength: 1, maxLength: 200, description: bt("b.pi.brain.dispatchPlanTool.1") }),
  body: Type.String({ minLength: 1, maxLength: 12000, description: bt("b.pi.brain.dispatchPlanTool.2") }),
  project_id: Type.Optional(Type.String({ description: bt("b.pi.brain.dispatchPlanTool.3") + " Leave empty for a personal errand that belongs to no project (research, files, small scripts); it runs in the errands workspace." })),
  provider: Type.Union([Type.Literal("codex"), Type.Literal("claude")]),
  acceptance: Type.String({ minLength: 1, maxLength: 2000, description: bt("b.pi.brain.dispatchPlanTool.4") }),
  matter_id: Type.Optional(Type.Integer({ minimum: 1, description: "Only when this continues an existing matter (see matter_list); otherwise a new matter is opened from the owner's words." }))
}, { additionalProperties: false }));

const reviseParams = () => (Type.Object({
  proposal_id: Type.String({ minLength: 1, description: bt("b.pi.brain.dispatchPlanTool.5") }),
  draft: Type.Optional(Type.String({ minLength: 1, maxLength: 12000 })),
  title: Type.Optional(Type.String({ minLength: 1, maxLength: 12000 })),
  body: Type.Optional(Type.String({ minLength: 1, maxLength: 12000 })),
  project_id: Type.Optional(Type.String({ minLength: 1 })),
  due_at: Type.Optional(Type.String({ minLength: 1, description: bt("b.pi.brain.dispatchPlanTool.6") })),
  skill_md: Type.Optional(Type.String({ minLength: 1, maxLength: 64000, description: bt("b.pi.brain.dispatchPlanTool.7") })),
  actions_json: Type.Optional(Type.String({ minLength: 1, maxLength: 64000, description: bt("b.pi.brain.dispatchPlanTool.8") })),
  change_summary: Type.Optional(Type.String({ minLength: 1, maxLength: 1000, description: bt("b.pi.brain.dispatchPlanTool.9") }))
}, { additionalProperties: false }));

export type DispatchContext = OwnerTurnContext & { conversationID?: string; onIssueEnqueued?: (projectID: string) => void };

export function createPiDispatchPlanTools(db: RunnerDatabase, context: DispatchContext = {}): ToolDefinition[] {
  if (isTriageSource(context.source)) return [];
  return [
    tool("dispatch_start", "Dispatch Start",
      bt("b.pi.brain.dispatchPlanTool.10"),
      planParams(), (input) => startDispatch(db, input as MobilePlan & { matter_id?: number }, context)),
    tool("proposal_revise", "Proposal Revise",
      bt("b.pi.brain.dispatchPlanTool.11"),
      reviseParams(), (input) => revise(db, input))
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

function startDispatch(db: RunnerDatabase, plan: MobilePlan & { matter_id?: number }, context: DispatchContext) {
  // 在某件事自己的会话里派活，就是给这件事派的。
  const own = matterIdOfConversation(context.conversationID);
  if (own !== null) plan = { ...plan, matter_id: resolveMatterId(db, own) };
  if (plan.matter_id && needsOwnerGoAhead(db, plan.matter_id)) {
    const card = proposeEntrustedIssue(db, { matterId: plan.matter_id, title: plan.title, projectId: cleanProjectId(plan.project_id),
      body: bt("b.pi.brain.dispatchPlanTool.12", { body: plan.body, acceptance: plan.acceptance }), now: new Date() });
    return { ok: true, started: false, waiting_for_owner: true, proposal_id: card.proposal_id,
      message: "A colleague asked for this, so the owner has to approve the task card first. Nothing has started; you will be woken when the result is in." };
  }
  // v0.4.0 M2.2：不填项目就是个人事务，派到内置的事务工作区。
  if (!cleanProjectId(plan.project_id)) plan = { ...plan, project_id: ensureErrandsProject(db).id, body: `${ERRAND_BRIEF}\n\n${plan.body}` };
  const { project, profile } = validateAppPlan({ database: db }, plan);
  const issue = createIssue(db, {
    title: plan.title, description: bt("b.pi.brain.dispatchPlanTool.12", { body: plan.body, acceptance: plan.acceptance }), status: "triage", project_id: project.id,
    ...(project.provider !== plan.provider && profile ? { agent_profile_id: profile.id } : {})
  });
  // v0.4.0 M2.1：交代的事是一件 Matter，验收结果交给主 Pi；挂事失败不影响已建的任务。
  let matterId: number | null = null;
  try { matterId = attachOwnerDispatch(db, context, { issueId: issue.id, title: plan.title, projectId: project.id, matterId: plan.matter_id }); }
  catch (error) { console.error(JSON.stringify({ event: "owner_dispatch_matter_failed", issue_id: issue.id, error: error instanceof Error ? error.message : String(error) })); }
  enqueueIssue(db, issue.id);
  context.onIssueEnqueued?.(project.id);
  recordBrainEvent(db, {
    origin: "owner_turn", kind: "dispatch_started", subjectRef: `issue:${issue.id}`, projectId: project.id,
    title: bt("b.pi.brain.dispatchPlanTool.13", { provider: plan.provider, title: plan.title }), importance: "info", detail: { issue_id: issue.id, provider: plan.provider }
  });
  return { ok: true, issue_id: issue.id, project_id: project.id, ...(matterId ? { matter_id: matterId } : {}),
    message: bt("b.pi.brain.dispatchPlanTool.14", { id: issue.id, provider: plan.provider }) };
}

const REVISE_FIELDS = ["draft", "title", "body", "project_id", "due_at", "skill_md", "actions_json", "change_summary"] as const;

function revise(db: RunnerDatabase, input: Record<string, unknown>) {
  const id = String(input.proposal_id ?? "");
  const proposal = getActionProposal(db, id);
  if (!proposal) return { ok: false, message: bt("b.pi.brain.dispatchPlanTool.15", { id }) };
  if (proposal.status !== "proposed") return { ok: false, message: bt("b.pi.brain.dispatchPlanTool.16") };
  const allowed = proposal.actions.length === 1 ? REVISABLE_PROPOSAL_FIELDS[proposal.actions[0]!.type] : undefined;
  if (!allowed) return { ok: false, message: bt("b.pi.brain.dispatchPlanTool.17") };
  const patch = Object.fromEntries(REVISE_FIELDS.filter((key) => typeof input[key] === "string").map((key) => [key, input[key] as string]));
  const keys = Object.keys(patch);
  if (keys.length === 0) return { ok: false, message: bt("b.pi.brain.dispatchPlanTool.19", { value: allowed.join(bt("b.pi.brain.dispatchPlanTool.18")) }) };
  if (keys.some((key) => !allowed.includes(key))) return { ok: false, message: bt("b.pi.brain.dispatchPlanTool.20", { value: allowed.join(bt("b.pi.brain.dispatchPlanTool.18")) }) };
  applyProposalRevision(db, id, patch, proposal.updated_at);
  recordBrainEvent(db, {
    origin: "owner_turn", kind: "proposal_revised", subjectRef: `proposal:${id}`,
    title: bt("b.pi.brain.dispatchPlanTool.21", { summary: proposal.summary }), detail: { fields: keys }
  });
  return { ok: true, message: bt("b.pi.brain.dispatchPlanTool.22", { value: keys.join(bt("b.pi.brain.dispatchPlanTool.18")) }) };
}

function cleanProjectId(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
