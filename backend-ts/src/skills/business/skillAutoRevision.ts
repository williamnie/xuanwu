/**
 * 用户 2026-11-19 定：玄武给已留下的技能提的修订直接生效，事后告诉用户改了什么。新技能仍要用户点「留下」。
 *
 * - 只处理 kind=revision、仍是草稿的候选；内容照常完整校验（不合规就留卡等用户看）。
 * - 生效后把卡标成已批准、动作已完成，账本记一行（现状摘要和简报会带到）。
 * - 自动生效的修订不扩大放权：放权规则只在用户点「留下」时写（piActionDispatch 的 SKILL_CANDIDATE_ACTION）。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { approveActionProposal, getActionProposal, updateActionProposalActions } from "../../db/repositories/pi/actionProposals.ts";
import { recordBrainEvent } from "../../pi/brain/brainLedger.ts";
import { adoptSkillCandidate, AUTO_REVISION_ACTOR, getSkillCandidate } from "./skillCandidates.ts";
import { parseSkillActions, type SkillActions } from "./skillActions.ts";
import { authorizedBusinessSkills } from "./skillGrants.ts";
import { bt } from "../../i18n/text.ts";

/** 「什么消息用得上」「什么时候能自动做」是用户的授权边界，改了要用户点头（ADR-XW-0103 §7.6）。 */
function triggerConditionsChanged(db: RunnerDatabase, skillKey: string, actionsJson: string): boolean {
  const current = authorizedBusinessSkills(db).find((item) => item.skill.key === skillKey)?.actions.trigger;
  let next: SkillActions["trigger"] | undefined;
  try { next = actionsJson.trim() ? parseSkillActions(actionsJson).trigger : undefined; } catch { return false; }
  return Boolean(current && next) && (current!.matches !== next!.matches || current!.auto_when !== next!.auto_when);
}

export type AutoRevisionResult = { applied: true; revision: string } | { applied: false; reason: string };

export async function autoApplySkillRevision(db: RunnerDatabase, candidateId: string): Promise<AutoRevisionResult> {
  const candidate = getSkillCandidate(db, candidateId);
  if (!candidate || candidate.kind !== "revision" || candidate.status !== "draft") return { applied: false, reason: "not_a_pending_revision" };
  const proposal = getActionProposal(db, candidate.proposal_id);
  const action = proposal?.actions[0];
  if (!proposal || !action || proposal.status !== "proposed") return { applied: false, reason: "card_not_pending" };
  if (triggerConditionsChanged(db, candidate.target_skill_key, String(action.payload.actions_json ?? ""))) return { applied: false, reason: "trigger_conditions_changed" };
  let adopted: Record<string, unknown>;
  try {
    adopted = await adoptSkillCandidate(db, action.payload, AUTO_REVISION_ACTOR);
  } catch (error) {
    return { applied: false, reason: error instanceof Error ? error.message : String(error) };
  }
  approveActionProposal(db, proposal.id, AUTO_REVISION_ACTOR);
  updateActionProposalActions(db, proposal.id, [{ ...action, execution_status: "completed", result: adopted as never }]);
  const summary = String(action.payload.change_summary ?? "").trim();
  recordBrainEvent(db, {
    origin: "skill", kind: "skill_revision_auto_applied", subjectRef: `skill_candidate:${candidate.id}`,
    title: bt("b.skills.business.skillAutoRevision.2", { skill_id: candidate.skill_id, value: summary ? bt("b.skills.business.skillAutoRevision.1", { summary }) : "" }).slice(0, 300), importance: "info",
    detail: { skill_id: candidate.skill_id, revision: adopted.revision, granted: adopted.granted }
  });
  return { applied: true, revision: String(adopted.revision ?? "") };
}
