/**
 * v0.4.0 M2.8：把大脑对「验收通过、等结论」的 issue 下的结论落到 issue 上（大纲 §5 验收只取证，结论交主 Pi）。
 * 主 Pi 回合结束后调用（pi/matters/mainPi.ts），这里有执行者，可以续跑：
 * - 大脑用 matter_redispatch 说没达到（redispatched + mode=same_issue）：原执行者在同一个会话里按大脑的要求接着改；
 * - 大脑做了别的决定，或回合失败走了兜底：采纳验收结论，issue 标完成（事项结不结案仍只看大脑）。
 * 还有待决事件没处理的不动，等下一个回合。
 */
import type { RunnerDatabase } from "../db/database.ts";
import { buildIssueCompletionCard, readCurrentIssueCompletionCard } from "../domain/acceptance/completionCard.ts";
import { allHeldIssues, brainReworkInstruction, brainVerdictPending, PI_ACCEPTANCE_HELD_EVENT } from "../pi/matters/matterHeldAcceptance.ts";
import type { PiAcceptanceDecision } from "../pi/issues/issueAcceptance.ts";
import { acceptIssue, applyPiAcceptanceDecision, type PiAcceptanceApplicationRuntime } from "./piAcceptanceApplication.ts";

export type BrainAcceptanceResult = { accepted: number[]; reworked: number[]; failed: Array<{ issue_id: number; error: string }> };

export async function applyBrainAcceptanceVerdicts(runtime: PiAcceptanceApplicationRuntime): Promise<BrainAcceptanceResult> {
  const result: BrainAcceptanceResult = { accepted: [], reworked: [], failed: [] };
  for (const issueId of allHeldIssues(runtime.database)) {
    if (brainVerdictPending(runtime.database, issueId)) continue;
    const held = heldDecision(runtime.database, issueId);
    const card = readCurrentIssueCompletionCard(runtime.database, issueId)
      ?? await buildIssueCompletionCard(runtime.database, issueId).catch(() => null);
    if (!held || !card || card.fingerprint !== held.fingerprint) continue;
    try {
      const instruction = brainReworkInstruction(runtime.database, issueId);
      if (instruction) {
        await applyPiAcceptanceDecision(runtime, card, {
          ...held.decision, decision: "continue_same_session", rationale: instruction, follow_up_prompt: instruction, unmet_requirements: [instruction]
        });
        result.reworked.push(issueId);
      } else {
        await acceptIssue(runtime, card, held.decision);
        result.accepted.push(issueId);
      }
    } catch (error) {
      result.failed.push({ issue_id: issueId, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return result;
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
