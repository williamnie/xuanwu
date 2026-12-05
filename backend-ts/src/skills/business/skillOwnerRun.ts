/**
 * v0.4.0 M2.5：技能当手脚，触发方式加上「主人一句话」。
 *
 * - 只在主人自己的对话里可用，只能跑已采纳（pi_skill_grants 有效、revision 与 actions 摘要都对得上）的技能。
 * - 采纳即授权：主人批过一次的技能，按它声明的命令和参数正则直接执行，不再出卡；参数不合声明就拒绝。
 * - 命令仍逐条走宿主核对（executeSkillRun 在执行时重新展开命令、重新核对授权），裸 shell、解释器、高危命令的防线不变。
 * - 技能里的回复草稿只在来自钉钉等外部会话时生成；主人一句话触发的没有外部会话，结果直接回给主人。
 */
import { createHash } from "node:crypto";
import { Type } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { RunnerDatabase } from "../../db/database.ts";
import { createIssue } from "../../db/repositories/issueCreate.ts";
import { enqueueIssue } from "../../db/repositories/issueActions.ts";
import { createPendingPiAction, type PiActionContext } from "../../pi/actions/actionEngine.ts";
import { isRunnerChatSource } from "../../pi/runnerTools/runnerChatAuthorization.ts";
import { formatModelVisibleToolOutput } from "../../security/promptInjectionDefense.ts";
import { cleanString } from "../../util/values.ts";
import { validateSkillParams } from "./skillActions.ts";
import { authorizedBusinessSkills, type BusinessSkill } from "./skillGrants.ts";
import { executeSkillRun, SKILL_RUN_ACTION } from "./skillRun.ts";

export const SKILL_OWNER_RUN_TOOL = "skill_run";
type Context = PiActionContext & { sourceTurn?: { id?: string; userPrompt?: string }; onIssueEnqueued?: (projectId: string) => void };

/** 已采纳、可以一句话调用的技能，给模型挑选。 */
export function ownerRunnableSkills(db: RunnerDatabase) {
  return authorizedBusinessSkills(db).map((item) => ({
    skill_id: item.skill.id, summary: item.actions.trigger.summary,
    params: Object.fromEntries(Object.entries(item.actions.params).map(([name, spec]) => [name, (spec as { description?: string }).description ?? ""]))
  }));
}

export function createSkillOwnerRunTools(db: RunnerDatabase, context: Context): ToolDefinition[] {
  if (!isRunnerChatSource(context.source)) return [];
  const tool: ToolDefinition = {
    name: SKILL_OWNER_RUN_TOOL, label: "Run Skill",
    description: "Run one of the owner's adopted skills right now because the owner asked for it in this turn (for example \"turn on the fish tank light\"). Call with no skill_id to list adopted skills and their params. Only adopted skills run; params must match what the skill declares.",
    parameters: Type.Object({
      skill_id: Type.Optional(Type.String({ maxLength: 120 })),
      params: Type.Optional(Type.Record(Type.String(), Type.String()))
    }, { additionalProperties: false }),
    async execute(_id, input) {
      let details: unknown;
      try { details = await run(db, context, (input ?? {}) as { skill_id?: string; params?: Record<string, string> }); }
      catch (error) { details = { ok: false, message: error instanceof Error ? error.message : String(error) }; }
      return { content: [{ type: "text", text: formatModelVisibleToolOutput(details, { source: "tool_output" }) }], details };
    }
  } as ToolDefinition;
  return [tool];
}

async function run(db: RunnerDatabase, context: Context, input: { skill_id?: string; params?: Record<string, string> }) {
  const skillId = cleanString(input.skill_id);
  if (!skillId) return { skills: ownerRunnableSkills(db) };
  const turnId = cleanString(context.sourceTurn?.id);
  if (!turnId || !cleanString(context.sourceTurn?.userPrompt)) throw new Error("skills run only when the owner asks in their own chat turn");
  const found = authorizedBusinessSkills(db).find((item) => item.skill.id === skillId);
  if (!found) throw new Error(`skill ${skillId} is not adopted; adopted skills: ${ownerRunnableSkills(db).map((item) => item.skill_id).join(", ") || "none"}`);
  const params = validateSkillParams(found.actions, input.params ?? {});
  const digest = createHash("sha256").update(JSON.stringify(params)).digest("hex").slice(0, 12);
  return runAdoptedSkill(db, context, found, params, { trigger: "owner_chat", evidence: `chat_turn:${turnId}`, idempotencyKey: `skill-owner-run:${turnId}:${found.skill.id}:${digest}` });
}

/**
 * 采纳即授权：主人点过「留下」的技能，按声明的触发方式（主人一句话、定时）来时直接执行，不再出卡。
 * executeSkillRun 在执行时仍按已安装技能重新展开命令、核对 revision 与摘要。
 */
export function runAdoptedSkill(
  db: RunnerDatabase, context: Context, found: BusinessSkill, params: Record<string, string>,
  input: { trigger: string; evidence: string; idempotencyKey: string }
) {
  const payload = {
    skill_id: found.skill.id, skill_key: found.skill.key, revision: found.skill.revision, actions_digest: found.digest, params,
    trigger_summary: found.actions.trigger.summary, trigger: input.trigger, evidence_refs: [input.evidence]
  };
  return createPendingPiAction(db, context, {
    actionType: SKILL_RUN_ACTION, payload, rationale: found.actions.trigger.summary, idempotencyKey: input.idempotencyKey,
    riskOverride: { requiresConfirmation: false, riskLevel: "low" }
  }, (record) => executeSkillRun(db, payload, record.id, undefined, {
    createIssue: (issue) => createIssue(db, { ...issue, description: cleanString(issue.description) || cleanString(issue.body), status: cleanString(issue.status) || "triage" } as never),
    enqueue: (issueId) => { const queued = enqueueIssue(db, issueId); context.onIssueEnqueued?.(queued.project_id); }
  }));
}
