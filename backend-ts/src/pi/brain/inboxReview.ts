/**
 * R5.4：分拣校验之后、落地之前，把要动手的结论（工程任务、回复草稿）交给玄武审议。
 *
 * - 开关 pi.brain.inbox_review：off（默认）完全不调；shadow 调、只记录、不改计划；on 按结果改。
 * - 没注入 deliberate（回放、测试）时不调，结果和改之前完全一样。
 * - 一段最多审议 3 条，多出的原样通过并记 note；每次审议写一行账本。
 * - 审议出任何错都按 keep 处理，分拣照常落地。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getIssue } from "../../db/repositories/issues.ts";
import { getProject } from "../../db/repositories/projects.ts";
import type { TriagePlan } from "../inbox/triageApply.ts";
import type { TriageContext } from "../inbox/triageContext.ts";
import { inboxReviewMode } from "./brainSettings.ts";
import { recordBrainEvent } from "./brainLedger.ts";
import { applyDeliberation } from "./inboxDeliberationApply.ts";
import type { InboxDeliberate, InboxVerdict } from "./inboxDeliberation.ts";
import { bt } from "../../i18n/text.ts";

export const INBOX_REVIEW_MAX_PER_SEGMENT = 3;
const LABELS = (): Record<string, string> => ({ triage_issue: bt("b.pi.brain.inboxReview.1"), reply_draft: bt("b.pi.brain.inboxReview.2") });

export async function reviewTriagePlan(db: RunnerDatabase, input: {
  plan: TriagePlan;
  context: Pick<TriageContext, "blocks">;
  chat: { id: number; label: string; project_id: string };
  deliberate?: InboxDeliberate;
  signal?: AbortSignal;
}): Promise<TriagePlan> {
  const { plan, deliberate } = input;
  if (!deliberate) return plan;
  const mode = inboxReviewMode(db);
  if (mode === "off") return plan;
  const decisions = [...plan.decisions];
  const notes = [...plan.notes];
  let reviewed = 0;
  for (const [index, decision] of decisions.entries()) {
    if (decision.conclusion !== "triage_issue" && decision.conclusion !== "reply_draft") continue;
    if (reviewed >= INBOX_REVIEW_MAX_PER_SEGMENT) { notes.push(`decision ${index}: brain_review_skipped_over_limit`); continue; }
    reviewed++;
    let verdict: InboxVerdict;
    try {
      verdict = await deliberate(db, {
        chatLabel: input.chat.label, chatProjectId: input.chat.project_id, segmentText: input.context.blocks.segment,
        decision: {
          conclusion: decision.conclusion, purpose: decision.purpose, reason: decision.reason, confidence: decision.confidence,
          ...(decision.draft !== undefined ? { draft: decision.draft } : {}),
          ...(decision.issue ? { issue: decision.issue } : {})
        }
      }, input.signal);
    } catch (error) {
      verdict = { verdict: "keep", failed: true, reason: error instanceof Error ? error.message : String(error) };
    }
    const outcome = applyDeliberation(decision, verdict, {
      projectExists: (id) => getProject(db, id) !== null,
      issueExists: (id) => getIssue(db, id) !== null
    });
    notes.push(`decision ${index}: ${outcome.note}${mode === "shadow" ? " (shadow)" : ""}`);
    if (mode === "on" && outcome.changed) decisions[index] = outcome.decision;
    recordBrainEvent(db, {
      origin: "inbox_review", kind: "reviewed", subjectRef: `inbox_chat:${input.chat.id}`, projectId: input.chat.project_id,
      title: bt("b.pi.brain.inboxReview.4", { value: LABELS()[decision.conclusion], value2: verdict.failed ? bt("b.pi.brain.inboxReview.3") : verdict.verdict }),
      importance: outcome.changed ? "notice" : "info",
      detail: { mode, verdict: verdict.verdict, failed: Boolean(verdict.failed), changed: outcome.changed }
    });
  }
  return { ...plan, decisions, notes };
}
