/**
 * v0.4.0 M2.8：把大脑对「验收通过、等结论」的 issue 下的结论落到 issue 上（大纲 §5 验收只取证，结论交主 Pi）。
 * 所有验收判通过的 issue 都等大脑（主人自己在验收卡上点了接受的除外）。主 Pi 回合结束后调用（pi/matters/mainPi.ts），这里有执行者，可以续跑：
 * - 大脑用 matter_redispatch 说没达到（redispatched + mode=same_issue）：原执行者在同一个会话里按大脑的要求接着改；
 * - 大脑做了别的决定，或回合失败走了兜底：采纳验收结论，issue 标完成（事项结不结案仍只看大脑）。
 * 还有待决事件没处理的不动，等下一个回合。
 */
import type { RunnerDatabase } from "../db/database.ts";
import { getIssue } from "../db/repositories/issues.ts";
import { startProjectLoop } from "./projectLoopManager.ts";
import { assertCompletionCardIntegrity, type CompletionCard } from "../domain/acceptance/completionCard.ts";
import { COMPLETION_CARD_EVENT_TYPE } from "../domain/acceptance/completionCardModel.ts";
import { recordIssueEvent } from "../db/repositories/issueEvents.ts";
import { allHeldIssues, brainReworkInstruction, brainVerdictPending, isAcceptanceHeld, PI_ACCEPTANCE_HELD_EVENT, PI_ACCEPTANCE_HOLD_RELEASED_EVENT } from "../pi/matters/matterHeldAcceptance.ts";
import type { PiAcceptanceDecision } from "../pi/issues/issueAcceptance.ts";
import { discardHeldCompletionReply } from "../pi/issues/completionReply.ts";
import { acceptIssue, applyPiAcceptanceDecision, type PiAcceptanceApplicationRuntime } from "./piAcceptanceApplication.ts";

export type BrainAcceptanceResult = { accepted: number[]; reworked: number[]; failed: Array<{ issue_id: number; error: string }> };

export async function applyBrainAcceptanceVerdicts(runtime: PiAcceptanceApplicationRuntime): Promise<BrainAcceptanceResult> {
  const result: BrainAcceptanceResult = { accepted: [], reworked: [], failed: [] };
  for (const issueId of allHeldIssues(runtime.database)) {
    if (brainVerdictPending(runtime.database, issueId)) continue;
    const held = heldDecision(runtime.database, issueId);
    if (!held) continue;
    try {
      // 用验收当时判的那张卡；issue 在此期间变了的，acceptIssue 自己会拒绝（stale）。
      const card = heldCard(runtime.database, issueId, held.fingerprint);
      if (!card) throw new Error("the completion card acceptance judged is no longer stored");
      const instruction = brainReworkInstruction(runtime.database, issueId);
      if (instruction) {
        discardHeldCompletionReply(runtime.database, issueId);
        await applyPiAcceptanceDecision(runtime, card, {
          ...held.decision, decision: "continue_same_session", rationale: instruction, follow_up_prompt: instruction, unmet_requirements: [instruction]
        });
        result.reworked.push(issueId);
      } else {
        await acceptIssue(runtime, card, held.decision);
        result.accepted.push(issueId);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result.failed.push({ issue_id: issueId, error: message });
      // 不让 issue 卡在等结论里：放开等待，请验收按当前事实重新取证（会产生新的待决事件给大脑）。
      if (isAcceptanceHeld(runtime.database, issueId)) {
        recordIssueEvent(runtime.database, issueId, PI_ACCEPTANCE_HOLD_RELEASED_EVENT, { card_fingerprint: held.fingerprint, error: message });
        recordIssueEvent(runtime.database, issueId, "issue.pi_acceptance_requested.v1", { reason: "brain_verdict_apply_failed" });
      }
    }
  }
  kickProjectLoops(runtime, [...result.accepted, ...result.reworked]);
  return result;
}

/** issue 结束后放开项目锁，排着的下一个 issue 接着跑（和验收协调器直接结束 issue 时一样）。 */
function kickProjectLoops(runtime: PiAcceptanceApplicationRuntime, issueIds: number[]): void {
  if (!runtime.providers) return;
  const projects = new Set<string>();
  for (const id of issueIds) {
    const issue = getIssue(runtime.database, id);
    if (issue && ["done", "failed", "cancelled", "needs_user"].includes(issue.status)) projects.add(issue.project_id);
  }
  for (const projectId of projects) startProjectLoop({ bus: runtime.bus, database: runtime.database, providers: runtime.providers }, projectId);
}

function heldCard(db: RunnerDatabase, issueId: number, fingerprint: string): CompletionCard | null {
  for (const row of db.sqlite.query<{ payload: string }, [number, string]>(
    "select payload from issue_events where issue_id = ? and type = ? order by id desc limit 20").all(issueId, COMPLETION_CARD_EVENT_TYPE)) {
    try {
      const card = (JSON.parse(row.payload) as { card?: unknown }).card;
      assertCompletionCardIntegrity(card);
      if (card.fingerprint === fingerprint) return card;
    } catch { continue; }
  }
  return null;
}

function heldDecision(db: RunnerDatabase, issueId: number): { fingerprint: string; decision: PiAcceptanceDecision } | null {
  const event = db.sqlite.query<{ payload: string }, [number, string]>(
    "select payload from issue_events where issue_id = ? and type = ? order by id desc limit 1").get(issueId, PI_ACCEPTANCE_HELD_EVENT);
  if (!event) return null;
  try {
    const payload = JSON.parse(event.payload) as { card_fingerprint?: string; decision?: PiAcceptanceDecision };
    return payload.card_fingerprint && payload.decision ? { fingerprint: payload.card_fingerprint, decision: payload.decision } : null;
  } catch { return null; }
}
