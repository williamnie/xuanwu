/**
 * R2：各流水线写账本的小函数，调用方只加一行。全部在事务提交之后调用，内部出错只告警（recordBrainEvent 保证）。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import type { InboxChatRecord } from "../../db/repositories/inbox/inboxChats.ts";
import type { InboxDecisionRecord } from "../../db/repositories/inbox/inboxDecisions.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { getPiMemoryItem } from "../../db/repositories/pi/memoryItems.ts";
import { recordBrainEvent, type BrainEventImportance } from "./brainLedger.ts";
import { bt } from "../../i18n/text.ts";

const CONCLUSION_LABELS = (): Record<string, string> => ({
  ignore: bt("b.pi.brain.brainLedgerHooks.1"), remember: bt("b.pi.brain.brainLedgerHooks.2"), reply_draft: bt("b.pi.brain.brainLedgerHooks.3"), todo: bt("b.pi.brain.brainLedgerHooks.4"), reminder: bt("b.pi.brain.brainLedgerHooks.5"),
  triage_issue: bt("b.pi.brain.brainLedgerHooks.6"), needs_review: bt("b.pi.brain.brainLedgerHooks.7")
});

function proposalSummary(db: RunnerDatabase, proposalId: string): string {
  try { return getActionProposal(db, proposalId)?.summary ?? ""; } catch { return ""; }
}

/** 一次分拣：一行汇总 + 每个新提案一行 + 每条新记忆一行。 */
export function recordTriageLedger(
  db: RunnerDatabase, chat: Pick<InboxChatRecord, "id" | "label" | "project_id">, decisions: InboxDecisionRecord[], memoryIds: string[] = []
): void {
  const counts = new Map<string, number>();
  for (const decision of decisions) counts.set(decision.conclusion, (counts.get(decision.conclusion) ?? 0) + 1);
  const parts = [...counts].map(([conclusion, n]) => `${CONCLUSION_LABELS()[conclusion] ?? conclusion} ${n}`);
  const chatName = chat.label || bt("b.pi.brain.brainLedgerHooks.8", { id: chat.id });
  const actionable = decisions.some((decision) => decision.conclusion === "reply_draft" || decision.conclusion === "triage_issue");
  recordBrainEvent(db, {
    origin: "inbox_triage", kind: "triage_applied", subjectRef: `inbox_chat:${chat.id}`, projectId: chat.project_id,
    title: bt("b.pi.brain.brainLedgerHooks.11", { chatName, value: parts.join(bt("b.pi.brain.brainLedgerHooks.9")) || bt("b.pi.brain.brainLedgerHooks.10") }), importance: actionable ? "notice" : "info",
    detail: Object.fromEntries(counts)
  });
  for (const decision of decisions) {
    if (!decision.proposal_id) continue;
    recordBrainEvent(db, {
      origin: "inbox_triage", kind: "proposal_created", subjectRef: `proposal:${decision.proposal_id}`, projectId: decision.project_id,
      title: bt("b.pi.brain.brainLedgerHooks.12", { value: CONCLUSION_LABELS()[decision.conclusion] ?? decision.conclusion, value2: proposalSummary(db, decision.proposal_id) || decision.purpose }),
      importance: "needs_owner", detail: { inbox_chat_id: chat.id, conclusion: decision.conclusion }
    });
  }
  for (const id of memoryIds) recordMemoryLedger(db, id);
}

export function recordMemoryLedger(db: RunnerDatabase, memoryId: string): void {
  let content = "";
  let projectId = "";
  try {
    const item = getPiMemoryItem(db, memoryId);
    content = item?.content ?? "";
    projectId = item?.scope === "project" ? item.scope_id : "";
  } catch { /* 读不到正文时只记 id */ }
  recordBrainEvent(db, {
    origin: "memory", kind: "memory_written", subjectRef: `memory:${memoryId}`, projectId,
    title: bt("b.pi.brain.brainLedgerHooks.13", { value: Array.from(content).slice(0, 60).join("") })
  });
}

const AUTONOMY_EVENTS = (): Record<string, { kind: string; label: string; importance: BrainEventImportance }> => ({
  auto_executed: { kind: "auto_executed", label: bt("b.pi.brain.brainLedgerHooks.14"), importance: "notice" },
  auto_pending_gate: { kind: "auto_pending_gate", label: bt("b.pi.brain.brainLedgerHooks.15"), importance: "needs_owner" },
  auto_failed: { kind: "auto_failed", label: bt("b.pi.brain.brainLedgerHooks.16"), importance: "needs_owner" },
  denied: { kind: "auto_denied", label: bt("b.pi.brain.brainLedgerHooks.17"), importance: "info" }
});

/** 放权引擎对一个提案的结果。status=asked 且规则是 auto 时，表示自动执行没有成功。 */
export function recordAutonomyLedger(db: RunnerDatabase, result: { proposal_id: string; status: string; decision?: { result: string } }): void {
  const status = result.status === "asked" && result.decision?.result === "auto" ? "auto_failed" : result.status;
  const event = AUTONOMY_EVENTS()[status];
  if (!event) return;
  recordBrainEvent(db, {
    origin: "inbox_autonomy", kind: event.kind, subjectRef: `proposal:${result.proposal_id}`,
    title: bt("b.pi.brain.brainLedgerHooks.18", { label: event.label, proposalSummary: proposalSummary(db, result.proposal_id) }), importance: event.importance
  });
}

const OWNER_LABELS = (): Record<string, { kind: string; label: string }> => ({
  approve: { kind: "approved", label: bt("b.pi.brain.brainLedgerHooks.19") },
  approve_always: { kind: "approved", label: bt("b.pi.brain.brainLedgerHooks.20") },
  reject: { kind: "rejected", label: bt("b.pi.brain.brainLedgerHooks.21") },
  close: { kind: "closed", label: bt("b.pi.brain.brainLedgerHooks.22") },
  request_changes: { kind: "revised", label: bt("b.pi.brain.brainLedgerHooks.23") }
});

/** 用户在网页或手机上处理了一张卡。 */
export function recordOwnerDecisionLedger(
  db: RunnerDatabase, input: { subjectRef: string; decision: string; title: string; reason?: string; channel: "web" | "mobile" }
): void {
  const label = OWNER_LABELS()[input.decision];
  if (!label) return;
  recordBrainEvent(db, {
    origin: "owner_decision", kind: label.kind, subjectRef: input.subjectRef,
    title: bt("b.pi.brain.brainLedgerHooks.24", { label: label.label, title: input.title }), detail: { channel: input.channel, reason: input.reason ?? "" }
  });
}

const RECOVERY_NEEDS_OWNER = new Set(["needs_user", "blocked"]);

/** 任务卡住后 Supervisor 的恢复决策（valid=false 表示模型输出无效，用了兜底决策）。 */
export function recordRecoveryLedger(db: RunnerDatabase, issueId: number, projectId: string, decision: string, valid: boolean): void {
  recordBrainEvent(db, {
    origin: "supervisor_recovery", kind: "recovery_decided", subjectRef: `issue:${issueId}`, projectId,
    title: bt("b.pi.brain.brainLedgerHooks.26", { issueId, decision, value: valid ? "" : bt("b.pi.brain.brainLedgerHooks.25") }),
    importance: RECOVERY_NEEDS_OWNER.has(decision) ? "needs_owner" : "info", detail: { decision, valid }
  });
}

/** 任务完成后的验收结论（decision 为空表示模型输出无效）。 */
export function recordAcceptanceLedger(db: RunnerDatabase, issueId: number, projectId: string, decision: string): void {
  recordBrainEvent(db, {
    origin: "acceptance", kind: "acceptance_decided", subjectRef: `issue:${issueId}`, projectId,
    title: bt("b.pi.brain.brainLedgerHooks.28", { issueId, value: decision || bt("b.pi.brain.brainLedgerHooks.27") }),
    importance: decision === "needs_user" || decision === "" ? "needs_owner" : "notice", detail: { decision }
  });
}

export function recordBriefLedger(db: RunnerDatabase, brief: { id: number; kind: string; delivery_status: string }): void {
  const label = brief.kind === "morning" ? bt("b.pi.brain.brainLedgerHooks.29") : brief.kind === "evening" ? bt("b.pi.brain.brainLedgerHooks.30") : bt("b.pi.brain.brainLedgerHooks.31");
  recordBrainEvent(db, {
    origin: "brief", kind: "brief_generated", subjectRef: `brief:${brief.id}`,
    title: bt("b.pi.brain.brainLedgerHooks.32", { label }), detail: { delivery_status: brief.delivery_status }
  });
}

export function recordReminderLedger(db: RunnerDatabase, reminder: { id: string | number; title: string; project_id?: string }): void {
  recordBrainEvent(db, {
    origin: "reminder", kind: "reminder_fired", subjectRef: `reminder:${reminder.id}`, projectId: reminder.project_id,
    title: bt("b.pi.brain.brainLedgerHooks.33", { title: reminder.title }), importance: "notice"
  });
}

/** 任务交付（Handoff 新建且为 ready / delivered）。由调用方在事务提交后调用。 */
export function recordHandoffLedger(
  db: RunnerDatabase, input: { issueId: number; projectId?: string; handoff: { id: string; status: string; summary: string } }
): void {
  recordBrainEvent(db, {
    origin: "handoff", kind: `handoff_${input.handoff.status}`, subjectRef: `issue:${input.issueId}`, projectId: input.projectId,
    title: bt("b.pi.brain.brainLedgerHooks.34", { issueId: input.issueId, summary: input.handoff.summary }), importance: "notice",
    detail: { handoff_id: input.handoff.id, status: input.handoff.status }
  });
}

/**
 * R6.2：玄武用了一次技能或 MCP（武器使用记录）。只记名字和成败，不记参数和返回内容。
 * 技能在统一工具审计里按 skill_use 记；MCP 只在真正执行 MCP 的地方记（SDK 层的审计会再记一遍，那里不挂）。
 */
export function recordWeaponLedger(
  db: RunnerDatabase, input: { kind: "skill_used" | "mcp_used"; name: string; ok: boolean; projectId?: string }
): void {
  const name = Array.from(input.name || "unknown").slice(0, 60).join("");
  recordBrainEvent(db, {
    origin: "weapon", kind: input.kind, subjectRef: input.kind === "skill_used" ? `skill:${name}` : `mcp:${name}`,
    projectId: input.projectId, title: `${input.kind === "skill_used" ? bt("b.pi.brain.brainLedgerHooks.35") : bt("b.pi.brain.brainLedgerHooks.36")} ${name}${input.ok ? "" : bt("b.pi.brain.brainLedgerHooks.37")}`,
    detail: { ok: input.ok }
  });
}
