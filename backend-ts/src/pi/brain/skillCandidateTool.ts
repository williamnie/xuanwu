/**
 * ADR-XW-0101 第 3 节「用户驱动」：用户在对话里说"把这件事总结成技能"时，玄武起草一张候选技能卡。
 *
 * 只出卡，不安装、不启用、不授权；留下 / 删除由用户在卡片上点，讨论修改用 proposal_revise。
 * 分拣与收件箱审议拿不到这个工具。
 */
import { Type } from "typebox";
import type { AgentToolResult, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { RunnerDatabase } from "../../db/database.ts";
import { formatModelVisibleToolOutput } from "../../security/promptInjectionDefense.ts";
import { createSkillCandidate } from "../../skills/business/skillCandidates.ts";
import { SKILL_ACTIONS_GUIDE_LINES } from "../../skills/business/skillActionsGuide.ts";
import { autoApplySkillRevision } from "../../skills/business/skillAutoRevision.ts";
import { isTriageSource } from "../contact/notifyUserTool.ts";
import { recordBrainEvent } from "./brainLedger.ts";
import { bt } from "../../i18n/text.ts";

export { PI_SKILL_CANDIDATE_TOOL_NAMES } from "./brainToolNames.ts";

const params = () => (Type.Object({
  skill_id: Type.String({ minLength: 1, maxLength: 64, description: bt("b.pi.brain.skillCandidateTool.1") }),
  skill_md: Type.String({ minLength: 1, maxLength: 64000, description: bt("b.pi.brain.skillCandidateTool.2") }),
  actions_json: Type.Optional(Type.String({ maxLength: 64000, description: SKILL_ACTIONS_GUIDE_LINES().join("") })),
  target_skill_key: Type.Optional(Type.String({ description: bt("b.pi.brain.skillCandidateTool.3") })),
  change_summary: Type.Optional(Type.String({ maxLength: 1000, description: bt("b.pi.brain.skillCandidateTool.4") })),
  evidence: Type.Optional(Type.Array(Type.Object({ label: Type.String({ maxLength: 60 }), text: Type.String({ maxLength: 600 }) }), {
    maxItems: 10, description: bt("b.pi.brain.skillCandidateTool.5")
  }))
}, { additionalProperties: false }));

export function createSkillCandidateTools(db: RunnerDatabase, context: { source?: string; conversationID?: string } = {}): ToolDefinition[] {
  if (isTriageSource(context.source)) return [];
  const tool: ToolDefinition<ReturnType<typeof params>> = {
    name: "skill_candidate_propose",
    label: "Skill Candidate Propose",
    description: bt("b.pi.brain.skillCandidateTool.6"),
    parameters: params(),
    async execute(_id, input) {
      let details: Record<string, unknown>;
      try {
        const target = typeof input.target_skill_key === "string" && input.target_skill_key.trim() ? input.target_skill_key.trim() : "";
        const { candidate, proposal } = createSkillCandidate(db, {
          skill_id: input.skill_id, skill_md: input.skill_md, actions_json: input.actions_json, change_summary: input.change_summary,
          origin: target ? "revision" : "user", kind: target ? "revision" : "new", target_skill_key: target,
          evidence: input.evidence, conversation_id: context.conversationID ?? ""
        });
        // 用户 2026-11-19 定：已留下技能的修订直接生效，事后告诉用户；新技能仍要用户点「留下」。
        const applied = target ? await autoApplySkillRevision(db, candidate.id) : null;
        if (applied?.applied) {
          details = { ok: true, applied: true, candidate_id: candidate.id, revision: applied.revision,
            message: bt("b.pi.brain.skillCandidateTool.7", { skill_id: candidate.skill_id }) };
        } else {
          recordBrainEvent(db, {
            origin: "skill", kind: "skill_candidate_proposed", subjectRef: `proposal:${proposal.id}`,
            title: bt("b.pi.brain.skillCandidateTool.8", { skill_id: candidate.skill_id }), importance: "needs_owner", detail: { candidate_id: candidate.id, origin: candidate.origin }
          });
          details = { ok: true, proposal_id: proposal.id, candidate_id: candidate.id, message: target
            ? bt("b.pi.brain.skillCandidateTool.10", { value: applied && !applied.applied ? applied.reason : bt("b.pi.brain.skillCandidateTool.9"), id: proposal.id })
            : bt("b.pi.brain.skillCandidateTool.11", { id: proposal.id }) };
        }
      } catch (error) {
        details = { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
      return { content: [{ type: "text", text: formatModelVisibleToolOutput(details) }], details } satisfies AgentToolResult<unknown>;
    }
  };
  return [tool as unknown as ToolDefinition];
}
