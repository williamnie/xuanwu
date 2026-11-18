/**
 * 分拣结论规划的辅助（从 triageApply.ts 拆出）：逐条校正、降级、合并溢出、记忆封顶、收尾。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { createActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { createAttentionInboxItem, createIntakeRun } from "../../db/repositories/intakeRuns.ts";
import type { InboxChatRecord } from "../../db/repositories/inbox/inboxChats.ts";
import { createInboxDecision, type InboxConclusion, type InboxDecisionRecord } from "../../db/repositories/inbox/inboxDecisions.ts";
import { updateInboxTriageRun, type InboxTriageRunPatch } from "../../db/repositories/inbox/inboxTriageRuns.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { rememberInferredMemory, INFERRED_MEMORY_SEGMENT_LIMIT, type InferredMemoryCandidate } from "../memory/inferredMemory.ts";
import type { InboxTriageJob } from "./inboxScheduler.ts";
import type { TriageContext, TriageContextMessage } from "./triageContext.ts";
import { TRIAGE_SCHEMA_ID, type TriageOutput, type TriageOutputDecision, type TriageOutputMemory } from "./triageSchema.ts";
import { assertSegmentPending, markCovered, markContext, writeMemories, basePayload, issuePayload, proposal, resolveProject, evidenceRefs, replyTarget, clean, clamp01, isoOrEmpty } from "./triageApplyWrites.ts";
import type { PlannedDecision, TriagePlan } from "./triageApply.ts";
import { TRIAGE_DRAFT_MAX_CHARS, TRIAGE_MEMORY_LIMIT, isSensitiveText } from "./triageApply.ts";

export function normalizeDecision(planned: PlannedDecision, source: TriageOutputDecision, index: number, notes: string[]): PlannedDecision {
  planned.memories = [...(source.memories ?? [])];
  switch (planned.conclusion) {
    case "reply_draft": {
      const purpose = clean(source.purpose);
      const draft = clean(source.draft);
      if (!purpose || !draft) {
        notes.push(`decision ${index}: reply_draft without ${purpose ? "draft" : "purpose"}; downgraded to ignore`);
        return { ...planned, conclusion: "ignore", reason: "no_concrete_ask" };
      }
      if (draft.length > TRIAGE_DRAFT_MAX_CHARS) notes.push(`decision ${index}: draft truncated to ${TRIAGE_DRAFT_MAX_CHARS} chars`);
      return { ...planned, purpose, draft: draft.slice(0, TRIAGE_DRAFT_MAX_CHARS) };
    }
    case "todo": {
      const title = clean(source.todo?.title);
      if (!title) return downgrade(planned, "missing_todo", index, notes);
      return { ...planned, todo: { title, due_at: isoOrEmpty(source.todo?.due_at) } };
    }
    case "reminder": {
      const text = clean(source.reminder?.text);
      const due = isoOrEmpty(source.reminder?.due_at);
      if (!text || !due) return downgrade(planned, "missing_reminder", index, notes);
      return { ...planned, reminder: { text, due_at: due } };
    }
    case "triage_issue": {
      const title = clean(source.issue?.title);
      if (!title) return downgrade(planned, "missing_issue", index, notes);
      return {
        ...planned,
        issue: {
          title, body: clean(source.issue?.body), project_id: clean(source.issue?.project_id),
          project_confidence: clamp01(source.issue?.project_confidence ?? 0)
        }
      };
    }
    case "run_skill": {
      const id = clean(source.skill?.id);
      if (!id) return downgrade(planned, "missing_skill", index, notes);
      return { ...planned, skill: { id, params: { ...(source.skill?.params ?? {}) } } };
    }
    case "remember":
      if (planned.memories.length === 0) notes.push(`decision ${index}: remember without memories`);
      return planned;
    default:
      return planned;
  }
}

export function downgrade(planned: PlannedDecision, reason: string, index: number, notes: string[]): PlannedDecision {
  notes.push(`decision ${index}: ${planned.conclusion} ${reason}; changed to needs_review`);
  return { ...planned, conclusion: "needs_review", reason, memories: [] };
}

/** 超出上限的结论合并成一个 needs_review，放在第一个溢出的位置。 */
export function mergeOverflow(
  decisions: PlannedDecision[], matches: (decision: PlannedDecision) => boolean, limit: number, reason: string, notes: string[],
  make: (conclusion: InboxConclusion, refs: string[], reason: string) => PlannedDecision
): PlannedDecision[] {
  let seen = 0;
  let merged: PlannedDecision | null = null;
  const result: PlannedDecision[] = [];
  for (const decision of decisions) {
    if (!matches(decision)) { result.push(decision); continue; }
    seen++;
    if (seen <= limit) { result.push(decision); continue; }
    if (!merged) { merged = make("needs_review", [], reason); result.push(merged); }
    merged.refs.push(...decision.refs);
    merged.event_ids.push(...decision.event_ids);
    if (decision.risk === "high") merged.risk = "high";
  }
  if (merged) notes.push(`${reason}: ${seen - limit} decision(s) merged into needs_review`);
  return result;
}

export function capMemories(decisions: PlannedDecision[], notes: string[]): void {
  let budget = TRIAGE_MEMORY_LIMIT;
  let dropped = 0;
  for (const decision of decisions) {
    if (decision.conclusion === "needs_review") {
      dropped += decision.memories.length;
      decision.memories = [];
      continue;
    }
    const kept = decision.memories.slice(0, budget);
    dropped += decision.memories.length - kept.length;
    budget -= kept.length;
    decision.memories = kept;
  }
  if (dropped > 0) notes.push(`memory limit: ${dropped} memory candidate(s) dropped`);
}

/** 第 6 条敏感词兜底与 5.4 截断说明。 */
export function finish(plan: TriagePlan, messages: Map<string, TriageContextMessage>, truncatedCount: number): TriagePlan {
  for (const decision of plan.decisions) {
    const texts = decision.refs.map((ref) => messages.get(ref)?.text ?? "");
    if (isSensitiveText(...texts, decision.purpose, decision.draft, decision.todo?.title, decision.reminder?.text,
      decision.issue?.title, decision.issue?.body, ...decision.memories.map((memory) => memory.text))) {
      decision.risk = "high";
    }
  }
  if (truncatedCount > 0 && plan.decisions[0]) {
    const note = `另有 ${truncatedCount} 条更早的消息超过单段上限，只作上下文`;
    plan.decisions[0].reason = plan.decisions[0].reason ? `${plan.decisions[0].reason}；${note}` : note;
    plan.notes.push(`segment truncated: ${truncatedCount} earlier message(s) marked context`);
  }
  return plan;
}
