/**
 * R2：各流水线写账本的小函数，调用方只加一行。全部在事务提交之后调用，内部出错只告警（recordBrainEvent 保证）。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import type { InboxChatRecord } from "../../db/repositories/inbox/inboxChats.ts";
import type { InboxDecisionRecord } from "../../db/repositories/inbox/inboxDecisions.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { getPiMemoryItem } from "../../db/repositories/pi/memoryItems.ts";
import { recordBrainEvent, type BrainEventImportance } from "./brainLedger.ts";

const CONCLUSION_LABELS: Record<string, string> = {
  ignore: "忽略", remember: "记住", reply_draft: "回复草稿", todo: "待办", reminder: "提醒",
  triage_issue: "工程任务", needs_review: "待复核"
};

function proposalSummary(db: RunnerDatabase, proposalId: string): string {
  try { return getActionProposal(db, proposalId)?.summary ?? ""; } catch { return ""; }
}

/** 一次分拣：一行汇总 + 每个新提案一行 + 每条新记忆一行。 */
export function recordTriageLedger(
  db: RunnerDatabase, chat: Pick<InboxChatRecord, "id" | "label" | "project_id">, decisions: InboxDecisionRecord[], memoryIds: string[] = []
): void {
  const counts = new Map<string, number>();
  for (const decision of decisions) counts.set(decision.conclusion, (counts.get(decision.conclusion) ?? 0) + 1);
  const parts = [...counts].map(([conclusion, n]) => `${CONCLUSION_LABELS[conclusion] ?? conclusion} ${n}`);
  const chatName = chat.label || `会话 ${chat.id}`;
  const actionable = decisions.some((decision) => decision.conclusion === "reply_draft" || decision.conclusion === "triage_issue");
  recordBrainEvent(db, {
    origin: "inbox_triage", kind: "triage_applied", subjectRef: `inbox_chat:${chat.id}`, projectId: chat.project_id,
    title: `${chatName}：${parts.join("、") || "无结论"}`, importance: actionable ? "notice" : "info",
    detail: Object.fromEntries(counts)
  });
  for (const decision of decisions) {
    if (!decision.proposal_id) continue;
    recordBrainEvent(db, {
      origin: "inbox_triage", kind: "proposal_created", subjectRef: `proposal:${decision.proposal_id}`, projectId: decision.project_id,
      title: `${CONCLUSION_LABELS[decision.conclusion] ?? decision.conclusion}：${proposalSummary(db, decision.proposal_id) || decision.purpose}`,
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
    title: `记住：${Array.from(content).slice(0, 60).join("")}`
  });
}

const AUTONOMY_EVENTS: Record<string, { kind: string; label: string; importance: BrainEventImportance }> = {
  auto_executed: { kind: "auto_executed", label: "自动执行", importance: "notice" },
  auto_pending_gate: { kind: "auto_pending_gate", label: "自动执行等确认", importance: "needs_owner" },
  auto_failed: { kind: "auto_failed", label: "自动执行失败", importance: "needs_owner" },
  denied: { kind: "auto_denied", label: "按规则驳回", importance: "info" }
};

/** 放权引擎对一个提案的结果。status=asked 且规则是 auto 时，表示自动执行没有成功。 */
export function recordAutonomyLedger(db: RunnerDatabase, result: { proposal_id: string; status: string; decision?: { result: string } }): void {
  const status = result.status === "asked" && result.decision?.result === "auto" ? "auto_failed" : result.status;
  const event = AUTONOMY_EVENTS[status];
  if (!event) return;
  recordBrainEvent(db, {
    origin: "inbox_autonomy", kind: event.kind, subjectRef: `proposal:${result.proposal_id}`,
    title: `${event.label}：${proposalSummary(db, result.proposal_id)}`, importance: event.importance
  });
}

const OWNER_LABELS: Record<string, { kind: string; label: string }> = {
  approve: { kind: "approved", label: "批准" },
  approve_always: { kind: "approved", label: "批准并以后都这样" },
  reject: { kind: "rejected", label: "驳回" },
  close: { kind: "closed", label: "关闭（已处理或改了再建）" },
  request_changes: { kind: "revised", label: "修改" }
};

/** 用户在网页或手机上处理了一张卡。 */
export function recordOwnerDecisionLedger(
  db: RunnerDatabase, input: { subjectRef: string; decision: string; title: string; reason?: string; channel: "web" | "mobile" }
): void {
  const label = OWNER_LABELS[input.decision];
  if (!label) return;
  recordBrainEvent(db, {
    origin: "owner_decision", kind: label.kind, subjectRef: input.subjectRef,
    title: `用户${label.label}：${input.title}`, detail: { channel: input.channel, reason: input.reason ?? "" }
  });
}

const RECOVERY_NEEDS_OWNER = new Set(["needs_user", "blocked"]);

/** 任务卡住后 Supervisor 的恢复决策（valid=false 表示模型输出无效，用了兜底决策）。 */
export function recordRecoveryLedger(db: RunnerDatabase, issueId: number, projectId: string, decision: string, valid: boolean): void {
  recordBrainEvent(db, {
    origin: "supervisor_recovery", kind: "recovery_decided", subjectRef: `issue:${issueId}`, projectId,
    title: `任务 #${issueId} 恢复决策：${decision}${valid ? "" : "（模型输出无效，按兜底）"}`,
    importance: RECOVERY_NEEDS_OWNER.has(decision) ? "needs_owner" : "info", detail: { decision, valid }
  });
}

/** 任务完成后的验收结论（decision 为空表示模型输出无效）。 */
export function recordAcceptanceLedger(db: RunnerDatabase, issueId: number, projectId: string, decision: string): void {
  recordBrainEvent(db, {
    origin: "acceptance", kind: "acceptance_decided", subjectRef: `issue:${issueId}`, projectId,
    title: `任务 #${issueId} 验收：${decision || "输出无效"}`,
    importance: decision === "needs_user" || decision === "" ? "needs_owner" : "notice", detail: { decision }
  });
}

export function recordBriefLedger(db: RunnerDatabase, brief: { id: number; kind: string; delivery_status: string }): void {
  const label = brief.kind === "morning" ? "早报" : brief.kind === "evening" ? "晚报" : "简报";
  recordBrainEvent(db, {
    origin: "brief", kind: "brief_generated", subjectRef: `brief:${brief.id}`,
    title: `${label}已生成`, detail: { delivery_status: brief.delivery_status }
  });
}

export function recordReminderLedger(db: RunnerDatabase, reminder: { id: string | number; title: string; project_id?: string }): void {
  recordBrainEvent(db, {
    origin: "reminder", kind: "reminder_fired", subjectRef: `reminder:${reminder.id}`, projectId: reminder.project_id,
    title: `提醒：${reminder.title}`, importance: "notice"
  });
}

/** 任务交付（Handoff 新建且为 ready / delivered）。由调用方在事务提交后调用。 */
export function recordHandoffLedger(
  db: RunnerDatabase, input: { issueId: number; projectId?: string; handoff: { id: string; status: string; summary: string } }
): void {
  recordBrainEvent(db, {
    origin: "handoff", kind: `handoff_${input.handoff.status}`, subjectRef: `issue:${input.issueId}`, projectId: input.projectId,
    title: `任务 #${input.issueId} 交付：${input.handoff.summary}`, importance: "notice",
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
    projectId: input.projectId, title: `${input.kind === "skill_used" ? "用了技能" : "用了 MCP"} ${name}${input.ok ? "" : "（失败）"}`,
    detail: { ok: input.ok }
  });
}
