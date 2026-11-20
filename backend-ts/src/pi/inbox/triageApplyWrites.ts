/**
 * 分拣结论落库用的辅助（从 triageApply.ts 拆出）：标记消息、写记忆、拼提案载荷、解析项目。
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
import type { PlannedDecision } from "./triageApply.ts";
import { INBOX_SOURCE_POLICY, PROJECT_CONFIDENCE_THRESHOLD, TriageSegmentChangedError } from "./triageApply.ts";

export function assertSegmentPending(db: RunnerDatabase, chatId: number, eventIds: number[]): void {
  if (eventIds.length === 0) return;
  const count = db.sqlite.query<{ n: number }, number[]>(
    `select count(*) as n from external_events where inbox_chat_id=? and inbox_status='pending' and id in (${eventIds.map(() => "?").join(",")})`
  ).get(chatId, ...eventIds)?.n ?? 0;
  if (count !== eventIds.length) throw new TriageSegmentChangedError(`segment changed during triage: ${count}/${eventIds.length} still pending`);
}

export function markCovered(db: RunnerDatabase, chatId: number, decisionId: number, eventIds: number[]): void {
  if (eventIds.length === 0) return;
  db.sqlite.run(
    `update external_events set inbox_status='covered', inbox_decision_id=? where inbox_chat_id=? and inbox_status='pending'
       and id in (${eventIds.map(() => "?").join(",")})`,
    [decisionId, chatId, ...eventIds]
  );
}

export function markContext(db: RunnerDatabase, chatId: number, eventIds: number[]): void {
  if (eventIds.length === 0) return;
  db.sqlite.run(
    `update external_events set inbox_status='context' where inbox_chat_id=? and inbox_status='pending'
       and id in (${eventIds.map(() => "?").join(",")})`,
    [chatId, ...eventIds]
  );
}

export function writeMemories(
  db: RunnerDatabase, chat: InboxChatRecord, decision: PlannedDecision, senders: string[], projectId: string, now: Date
): string[] {
  if (decision.memories.length === 0) return [];
  const candidates: InferredMemoryCandidate[] = decision.memories.map((memory) => ({
    text: redactSensitiveText(memory.text), kind: memory.kind, about: memory.about, valid_until: memory.valid_until,
    confidence: decision.confidence
  }));
  const result = rememberInferredMemory(db, {
    source: chat.source, inboxChatID: chat.id, senders, projectID: projectId || undefined,
    sourceLabel: `${chat.source} · ${chat.label || chat.chat_key}`, eventRefs: decision.refs, now
  }, candidates);
  return result.written.map((item) => item.id);
}

export function basePayload(chat: InboxChatRecord, runId: number, evidence: string[]) {
  return {
    source: chat.source,
    source_kind: "inbox",
    origin: "external",
    inbox_chat_id: chat.id,
    inbox_triage_run_id: runId,
    evidence_refs: evidence,
    action_mode: INBOX_SOURCE_POLICY.action_mode,
    source_policy: structuredClone(INBOX_SOURCE_POLICY) as Record<string, unknown>
  };
}

export function issuePayload(
  db: RunnerDatabase, base: ReturnType<typeof basePayload>, chat: InboxChatRecord, decision: PlannedDecision,
  project: { project_id: string; confidence: number; confirmation_required: boolean }
) {
  const links = sourceLinks(db, decision.event_ids);
  const sourceLines = links.map((link) => `- external_event:${link.external_event_id}${link.url ? ` ${link.url}` : ""}`);
  const body = [
    redactSensitiveText(decision.issue!.body || decision.reason),
    "",
    "## 来源",
    `- ${chat.source} · ${chat.label || chat.chat_key}（inbox_chat:${chat.id}）`,
    ...sourceLines
  ].join("\n").trim();
  return {
    ...base,
    title: redactSensitiveText(decision.issue!.title),
    body,
    status: "triage",
    project_id: project.project_id,
    project_confidence: project.confidence,
    project_confirmation_required: project.confirmation_required,
    project_confirmed: false,
    source_links: links,
    issue_policy: { ...INBOX_SOURCE_POLICY.issue_policy, require_project_confirmation: project.confirmation_required }
  };
}

export function proposal(
  db: RunnerDatabase, runId: number, index: number, chat: InboxChatRecord, decision: PlannedDecision, evidence: string[],
  type: string, payload: Record<string, unknown>, summary: string, now: Date, targetHints: Record<string, unknown>[] = []
): string {
  const record = createActionProposal(db, {
    id: `inbox-triage-${runId}-${index + 1}`,
    origin: "inbox",
    skill_run_id: `inbox_triage_run:${runId}`,
    source_item_ids: [`inbox_chat:${chat.id}`],
    summary: summary || decision.reason || type,
    evidence_refs: evidence,
    target_hints: targetHints,
    confidence: decision.confidence,
    status: "proposed",
    actions: [{
      id: `action-1-${type.replace(/[^a-z0-9]+/gi, "-")}`,
      type, payload, risk: decision.risk, requires_approval: true, confidence: decision.confidence,
      rationale: redactSensitiveText(decision.reason), summary: summary || decision.reason, evidence_refs: evidence, target_hints: targetHints
    }]
  }, now);
  return record.id;
}

export type DecisionProposalInput = {
  runId: number; index: number; chat: InboxChatRecord; decision: PlannedDecision; evidence: string[]; now: Date;
  project?: { project_id: string; confidence: number; confirmation_required: boolean } | null;
  skill?: { payload: Record<string, unknown>; summary: string } | null;
};

/** 回复草稿、技能执行、建 issue 三种结论的提案。分拣当场建，或用户在会话关联卡上选"另开"后再建（ADR-XW-0102）。 */
export function createDecisionProposal(db: RunnerDatabase, input: DecisionProposalInput): string {
  const { runId, index, chat, decision, evidence, now } = input;
  const base = basePayload(chat, runId, evidence);
  if (decision.conclusion === "reply_draft") {
    return proposal(db, runId, index, chat, decision, evidence, "message.reply_draft", {
      ...base,
      draft: redactSensitiveText(decision.draft ?? ""),
      purpose: redactSensitiveText(decision.purpose),
      reply_target: replyTarget(chat),
      external_event_id: Math.max(...decision.event_ids),
      target_chat_key: chat.chat_key,
      target_thread_key: chat.thread_key
    }, redactSensitiveText(decision.purpose), now);
  }
  if (decision.conclusion === "run_skill") {
    if (!input.skill) return "";
    return proposal(db, runId, index, chat, decision, evidence, "skill.run", { ...base, ...input.skill.payload }, input.skill.summary, now);
  }
  if (decision.conclusion === "triage_issue" && input.project) {
    return proposal(db, runId, index, chat, decision, evidence, "issue.create",
      issuePayload(db, base, chat, decision, input.project), redactSensitiveText(decision.issue!.title), now,
      input.project.project_id ? [{ kind: "project", id: input.project.project_id, confidence: input.project.confidence }] : []);
  }
  return "";
}

/** 7.4：只接受这件事从项目列表里选出的项目，低置信或项目要求确认时标记需确认。 */
export function resolveProject(
  decision: PlannedDecision, project: TriageContext["project"], requiring: Set<string>
): { project_id: string; confidence: number; confirmation_required: boolean } {
  const candidate = decision.issue?.project_id ?? "";
  const projectId = project.project_ids.includes(candidate) ? candidate : "";
  const confidence = projectId ? decision.issue?.project_confidence ?? 0 : 0;
  return {
    project_id: projectId,
    confidence,
    confirmation_required: projectId === "" || confidence < PROJECT_CONFIDENCE_THRESHOLD || requiring.has(projectId)
  };
}

/** 回复草稿把最后一条被覆盖的消息放在最前，执行侧据此定位回复的消息。 */
export function evidenceRefs(decision: PlannedDecision): string[] {
  const ids = [...decision.event_ids].sort((a, b) => b - a);
  return ids.map((id) => `external_event:${id}`);
}

export function replyTarget(chat: InboxChatRecord): Record<string, unknown> {
  return structuredClone(chat.reply_target ?? {});
}

export function sourceLinks(db: RunnerDatabase, eventIds: number[]): { external_event_id: number; url: string }[] {
  return [...eventIds].sort((a, b) => a - b).map((id) => {
    const row = db.sqlite.query<{ json: string | null }, [number]>("select normalized_message_json as json from external_events where id=?").get(id);
    let url = "";
    try { url = String(JSON.parse(row?.json ?? "{}")?.url ?? ""); } catch { url = ""; }
    return { external_event_id: id, url: /^https?:\/\//i.test(url) ? url : "" };
  });
}

export function clean(value: string | undefined): string {
  return (value ?? "").trim();
}

export function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

export function isoOrEmpty(value: string | undefined): string {
  const text = clean(value);
  if (!text) return "";
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : "";
}
