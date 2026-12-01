/**
 * ADR-XW-0101：候选技能「改一下」在后台进行。
 *
 * 改写整份 SKILL.md / actions.json 常超过网关 30 秒的等待，网页和手机都只提交一句话就返回；
 * 改写仍经 reviseProposal（只改白名单字段、改完重新校验），完成后卡片版本变化，两端随之刷新。
 * 状态只在内存里：一个候选同时只改一份；失败原因留给列表展示，重启后清空（卡片内容不受影响）。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { recordBrainEvent } from "../../pi/brain/brainLedger.ts";
import type { TriageModel } from "../../pi/inbox/triageRunner.ts";
import { SKILL_CANDIDATE_ACTION } from "./skillCandidates.ts";
import { bt } from "../../i18n/text.ts";

export type CandidateRevisionState = { status: "revising" | "failed"; instruction: string; error?: string; at: string };
type Revise = (db: RunnerDatabase, id: string, instruction: string, model?: TriageModel) => Promise<unknown>;

const states = new Map<string, CandidateRevisionState>();
const running = new Map<string, Promise<void>>();

export function isSkillCandidateProposal(db: RunnerDatabase, proposalId: string): boolean {
  const proposal = getActionProposal(db, proposalId);
  return proposal?.actions.length === 1 && proposal.actions[0]!.type === SKILL_CANDIDATE_ACTION;
}

export function candidateRevisionState(proposalId: string): CandidateRevisionState | null {
  return states.get(proposalId) ?? null;
}

/** 开始一次后台改写；已有一份在改时返回 false。 */
export function startCandidateRevision(db: RunnerDatabase, proposalId: string, instruction: string, revise: Revise, model?: TriageModel): boolean {
  const text = instruction.trim();
  if (!text) throw new Error(bt("b.skills.business.skillCandidateRevision.1"));
  if (running.has(proposalId)) return false;
  states.set(proposalId, { status: "revising", instruction: text.slice(0, 500), at: new Date().toISOString() });
  const job = revise(db, proposalId, text, model)
    .then(() => {
      states.delete(proposalId);
      recordBrainEvent(db, { origin: "skill", kind: "skill_candidate_revised", subjectRef: `proposal:${proposalId}`, title: bt("b.skills.business.skillCandidateRevision.2", { text }) });
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      states.set(proposalId, { status: "failed", instruction: text.slice(0, 500), error: message.slice(0, 300), at: new Date().toISOString() });
    })
    .finally(() => { running.delete(proposalId); });
  running.set(proposalId, job);
  return true;
}

/** 测试用：等当前这份改完。 */
export async function settleCandidateRevision(proposalId: string): Promise<void> {
  await running.get(proposalId);
}
