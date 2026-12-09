import { requireAutonomyUser } from "../pi/piAutonomyApi.ts";
import { recordOwnerDecisionLedger } from "../../pi/brain/brainLedgerHooks.ts";
// 手机端的卡片处理由 http/app/appDecisions.ts 统一记账，这里跳过，免得记两行。
const MOBILE_ACTOR = "user:mobile";
import type { RunnerDatabase } from "../../db/database.ts";
import {
  getActionProposal,
  getPiAction,
  getPiApprovalRequest,
  listPiActionEvents,
  rejectActionProposal,
  type ActionProposalRecord,
  type PiAction
} from "../../db/repositories/pi.ts";
import { updateAttentionInboxItemStatus } from "../../db/repositories/intakeRuns.ts";
import type { EventBus } from "../../events/bus.ts";
import { resolvePiApprovalRequestFromFeishu } from "../../integrations/feishu/feishuApprovalRequests.ts";
import type { ExecutorProvider, ExecutorProviderId } from "../../providers/types.ts";
import { recordPiActionAuditEvent } from "../../pi/actions/actionEngine.ts";
import { executeApprovedPiAction, resolvePiActionDecision } from "../pi/piActionDecision.ts";
import { approveAndExecuteActionProposal, type ExecutionSummary } from "../pi/piActionProposalExecution.ts";
import { applyInboxProposalRejection } from "../pi/piAutonomyDecisions.ts";
import { isInboxProposal } from "../../pi/actions/inboxAutonomy.ts";
import { closeDecisionReason, isNeutralClose, parseProposalClose, recordProposalClose, type ProposalClose } from "../../pi/inbox/proposalCloseReason.ts";
import { findSelfReplyForProposal, recordHandledElsewhere, recordSilentIgnore } from "../../pi/feedback/behaviorFeedback.ts";
import { createTodoFromProposal } from "../../pi/inbox/todos.ts";
import type { ProjectLoopStarter } from "../pi/piActionDispatch.ts";
import { HttpError } from "../errors.ts";
import { cleanString } from "../../util/values.ts";
import { bt } from "../../i18n/text.ts";
import { getIssue } from "../../db/repositories/issues.ts";
import { createReadApiDomainHandlers } from "../readApiDomain.ts";

type AttentionDecisionContext = {
  bus?: EventBus;
  database: RunnerDatabase;
  providers?: Partial<Record<ExecutorProviderId, ExecutorProvider>>;
  startProjectLoop?: ProjectLoopStarter;
};

type DecisionBody = Record<string, unknown>;

export const LEGACY_ATTENTION_MUTATION_HEADERS = {
  deprecation: "true",
  link: '</api/command-center/summary?sections=attention>; rel="successor-version"',
  warning: '299 - "Use the Command Center Attention decision endpoint"'
} as const;

export async function resolveAttentionDecision(
  context: AttentionDecisionContext,
  input: { action: string; request?: Request; body: DecisionBody; relatedRefs: string[]; sourceRefs: Array<{ authority: string; local_id: string }> }
): Promise<{ decision_ref: string; result: unknown }> {
  const candidates = decisionRefs(input.sourceRefs, input.relatedRefs);
  const ref = selectedDecisionRef(input.body, candidates);
  if (ref.startsWith("proposal:")) {
    return { decision_ref: ref, result: await resolveProposalDecision(context, ref.slice("proposal:".length), input.action, input.body, input.request) };
  }
  if (ref.startsWith("pi_action:")) {
    return { decision_ref: ref, result: await resolveInternalActionDecision(context, ref.slice("pi_action:".length), input.action, input.body) };
  }
  if (ref.startsWith("approval:")) {
    return { decision_ref: ref, result: await resolveProviderApprovalDecision(context, ref.slice("approval:".length), input.action, input.body) };
  }
  throw new HttpError(409, "Attention has no proposal or approval decision target");
}

export async function resolveProposalDecision(
  context: AttentionDecisionContext,
  proposalID: string,
  action: string,
  body: DecisionBody,
  request?: Request
): Promise<ActionProposalRecord & { executions?: ExecutionSummary[] }> {
  const proposal = getActionProposal(context.database, proposalID);
  if (!proposal) throw new HttpError(404, "action proposal not found");
  const always = action === "approve_always" || (action === "approve" && cleanString(body.decision) === "approve_always");
  const approval = action === "approve" || action === "approve_always";
  const user = request && approval && (isInboxProposal(proposal) || always) ? requireAutonomyUser(request) : undefined;
  const actor = always && user && !cleanString(body.actor) ? user : actorID(body);
  if (always && !isInboxProposal(proposal)) throw new HttpError(400, "approve_always on proposals is only supported for inbox proposals");
  if (approval) {
    const result = await approveAndExecuteActionProposal(context, {
      actionEdits: actionEdits(body.action_edits ?? body.actionEdits),
      actor,
      proposalID,
      approveAlways: always ? { scopeKind: cleanString(body.scope_kind ?? body.scopeKind) || "chat", reason: cleanString(body.reason) } : undefined
    });
    recordProposalAudit(context.database, result, "action_proposal.approved", actor, cleanString(body.reason));
    await startApprovedInboxIssues(context, result, actor);
    if (actor !== MOBILE_ACTOR) recordOwnerDecisionLedger(context.database, { subjectRef: `proposal:${result.id}`, decision: action, title: result.summary, channel: "web" });
    for (const [index, execution] of result.executions.entries()) {
      const child = getPiAction(context.database, execution.pi_action_id);
      if (child) recordProposalAuditOnAction(
        context.database,
        child.id,
        result.id,
        "action_proposal.action_mapped",
        actor,
        "",
        { proposal_action_id: result.actions[index]?.id ?? "" }
      );
    }
    return result;
  }
  if (action !== "reject") throw new HttpError(400, "unsupported proposal decision");
  const wasOpen = proposal.status === "proposed";
  let close: ProposalClose | null;
  try { close = parseProposalClose(body); } catch (error) { throw new HttpError(400, error instanceof Error ? error.message : String(error)); }
  // 「我已经处理了」「改了再建」不是驳回：不进放权统计，待办记为已办。
  const reason = close ? closeDecisionReason(close) : cleanString(body.reason);
  const rejected = rejectActionProposal(context.database, proposalID, actor, reason);
  // 丢弃草稿多半是已经自己回了，也不是驳回（ADR-XW-0103 第 4 节）。
  let resolvedProposal = rejected;
  if (wasOpen && isInboxProposal(rejected) && rejected.resolution === "draft_unused") {
    const matched = findSelfReplyForProposal(context.database, rejected);
    if (matched.reply) {
      context.database.sqlite.run(
        "update pi_action_proposals set resolution = 'handled_by_user' where id = ?",
        [rejected.id]
      );
      resolvedProposal = { ...rejected, resolution: "handled_by_user" };
      recordHandledElsewhere(context.database, {
        signalKind: "discard_after_self_reply",
        subjectRef: `proposal:${rejected.id}`,
        inboxChatId: matched.chatId,
        actor,
        itemCreatedAt: rejected.created_at,
        actedAt: matched.reply.occurred_at,
        summary: rejected.summary,
        detail: {
          draft: typeof rejected.actions[0]?.payload?.draft === "string" ? rejected.actions[0].payload.draft.slice(0, 240) : "",
          actual_reply: matched.reply.content.slice(0, 240),
          reply_event_id: matched.reply.event_id
        }
      });
    } else {
      recordSilentIgnore(context.database, {
        signalKind: "discard_without_followup",
        subjectRef: `proposal:${rejected.id}`,
        inboxChatId: matched.chatId,
        actor,
        summary: rejected.summary,
        detail: { reason: reason || "discard" }
      });
    }
  } else if (wasOpen && isInboxProposal(rejected) && rejected.resolution === "handled_by_user") {
    const chatId = Number(/^inbox_chat:(\d+)$/.exec(rejected.source_item_ids[0] ?? "")?.[1] ?? 0);
    recordHandledElsewhere(context.database, {
      signalKind: "user_handled",
      subjectRef: `proposal:${rejected.id}`,
      inboxChatId: chatId,
      actor,
      itemCreatedAt: rejected.created_at,
      summary: rejected.summary,
      detail: { reason }
    });
  }
  const neutral = isNeutralClose(close) || resolvedProposal.resolution === "draft_unused" || resolvedProposal.resolution === "handled_by_user";
  // TD-3 第 7 节：用户驳回 Inbox 提案计入会话级驳回，并把放行这一类的 auto 规则改回 ask。
  if (wasOpen && !neutral) applyInboxProposalRejection(context.database, resolvedProposal, actor, reason);
  if (wasOpen && close && isInboxProposal(resolvedProposal)) recordProposalClose(context.database, resolvedProposal, close, actor);
  // 「记成待办」：真的建一条待办，在待办列表和动态里都看得到（以前只写了分拣标注）。
  if (wasOpen && close?.code === "todo" && isInboxProposal(resolvedProposal) && createTodoFromProposal(context.database, resolvedProposal, actor) > 0) {
    context.bus?.publish({ type: "attention.inbox_todo_updated", payload: JSON.stringify({ proposal_id: resolvedProposal.id, status: "new" }), created_at: new Date().toISOString() });
  }
  for (const source of resolvedProposal.source_item_ids) {
    const id = inboxItemID(source);
    if (id > 0) updateAttentionInboxItemStatus(context.database, id, neutral ? "actioned" : "ignored");
  }
  recordProposalAudit(context.database, resolvedProposal, neutral ? "action_proposal.closed_by_user" : "action_proposal.rejected", actor, reason);
  if (actor !== MOBILE_ACTOR) recordOwnerDecisionLedger(context.database, { subjectRef: `proposal:${resolvedProposal.id}`, decision: neutral ? "close" : "reject", title: resolvedProposal.summary, reason, channel: "web" });
  return resolvedProposal;
}

export async function resolveInternalActionDecision(
  context: AttentionDecisionContext,
  actionID: string,
  action: string,
  body: DecisionBody = {}
): Promise<PiAction> {
  if (action === "execute") return await executeApprovedPiAction(context, actionID);
  if (!["approve", "approve_always", "reject", "request_changes", "snooze"].includes(action)) {
    throw new HttpError(400, "unsupported PI action decision");
  }
  return await resolvePiActionDecision(context, {
    actionID,
    actor: actorID(body),
    comment: cleanString(body.comment ?? body.reason ?? body.requested_changes),
    decision: action as "approve" | "approve_always" | "reject" | "request_changes" | "snooze",
    reason: cleanString(body.reason),
    scopeKind: cleanString(body.scope_kind ?? body.scopeKind) || undefined,
    snoozedUntil: cleanString(body.until ?? body.snoozed_until)
  });
}

export async function resolveProviderApprovalDecision(
  context: AttentionDecisionContext,
  approvalID: string,
  action: string,
  body: DecisionBody = {}
): Promise<unknown> {
  const approval = getPiApprovalRequest(context.database, approvalID);
  if (!approval) throw new HttpError(404, bt("b.http.work.attentionDecisionService.1"));
  const decision = providerDecision(action, body);
  try {
    const result = await resolvePiApprovalRequestFromFeishu(context.database, {
      decision,
      providers: context.providers,
      requestID: approvalID,
      scope: cleanString(body.scope) || "turn"
    });
    const resolved = getPiApprovalRequest(context.database, approvalID);
    context.bus?.publish({
      projectId: resolved?.project_id,
      status: result.status,
      type: "approval.resolved",
      payload: JSON.stringify({ approval_id: approvalID, decision: resolved?.resolved_decision, scope: resolved?.resolved_scope })
    });
    return result;
  } catch (error) {
    throw new HttpError(409, error instanceof Error ? error.message : "PI approval request failed");
  }
}

function decisionRefs(
  sources: Array<{ authority: string; local_id: string }>,
  related: string[]
): string[] {
  return [...new Set([
    ...sources.flatMap((ref) => {
      if (ref.authority === "pi_actions") return [`pi_action:${ref.local_id}`];
      if (ref.authority === "pi_approval_requests") return [`approval:${ref.local_id}`];
      return [];
    }),
    ...related.filter((ref) => ref.startsWith("proposal:"))
  ])];
}

function selectedDecisionRef(body: DecisionBody, candidates: string[]): string {
  const requested = cleanString(body.decision_ref ?? body.decisionRef);
  if (requested !== "") {
    if (!candidates.includes(requested)) throw new HttpError(409, "decision_ref is not linked to this Attention");
    return requested;
  }
  if (candidates.length !== 1) throw new HttpError(409, "decision_ref is required when Attention has multiple decision targets");
  return candidates[0];
}

function providerDecision(action: string, body: DecisionBody): string {
  const explicit = cleanString(body.decision);
  if (explicit !== "") return explicit;
  if (action === "approve") return "approve";
  if (action === "reject") return "deny";
  if (action === "snooze") return "defer";
  throw new HttpError(400, "unsupported approval decision");
}

function recordProposalAudit(
  db: RunnerDatabase,
  proposal: NonNullable<ReturnType<typeof getActionProposal>>,
  eventType: string,
  actor: string,
  reason: string
): void {
  const parent = getPiAction(db, proposal.skill_run_id);
  if (!parent) return;
  recordProposalAuditOnAction(db, parent.id, proposal.id, eventType, actor, reason, {
    action_count: proposal.actions.length,
    source_item_ids: proposal.source_item_ids,
    status: proposal.status
  });
}

function recordProposalAuditOnAction(
  db: RunnerDatabase,
  actionID: string,
  proposalID: string,
  eventType: string,
  actor: string,
  reason = "",
  extra: Record<string, unknown> = {}
): void {
  const action = getPiAction(db, actionID);
  if (!action || hasProposalEvent(db, actionID, proposalID, eventType)) return;
  recordPiActionAuditEvent(db, action, eventType, {
    actor,
    decision: eventType.split(".").at(-1),
    payload: { ...extra, proposal_id: proposalID, proposal_ref: `proposal:${proposalID}` },
    reason
  });
}

function hasProposalEvent(db: RunnerDatabase, actionID: string, proposalID: string, eventType: string): boolean {
  return listPiActionEvents(db, { actionId: actionID, eventType }).some((event) => {
    try { return (JSON.parse(event.payload_json) as { proposal_id?: string }).proposal_id === proposalID; } catch { return false; }
  });
}

function actorID(body: DecisionBody): string {
  const direct = cleanString(body.actor);
  if (direct) return direct;
  const audit = objectValue(body.audit);
  const actor = objectValue(audit.actor);
  return cleanString(actor.id) || "user";
}

function actionEdits(value: unknown): Record<string, { payload?: DecisionBody }> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, { payload?: DecisionBody }>
    : {};
}

function inboxItemID(value: string): number {
  const match = /^(?:attention_inbox_item:)?(\d+)$/.exec(value.trim());
  const id = Number(match?.[1] ?? 0);
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
}

function objectValue(value: unknown): DecisionBody {
  return value && typeof value === "object" && !Array.isArray(value) ? value as DecisionBody : {};
}

/**
 * 小北 2026-12-09 定：收件箱提案经人批准（点「好」、网页同意、IM 回复同意）就是让玄武开工，
 * 建出来的任务直接入队，不再停在 triage 等第二次点开工。自动放权（inbox_autonomy）建的任务不走这里，仍停在 triage。
 * 入队失败不影响批准本身，任务留在 triage，由原有卡片和看板兜底。
 */
async function startApprovedInboxIssues(
  context: AttentionDecisionContext, proposal: ActionProposalRecord & { executions?: ExecutionSummary[] }, actor: string
): Promise<void> {
  if (!isInboxProposal(proposal)) return;
  const issues = createReadApiDomainHandlers(context).issues;
  for (const action of proposal.actions) {
    if (action.type !== "issue.create" || action.execution_status !== "completed" || typeof action.result?.id !== "number") continue;
    if (getIssue(context.database, action.result.id)?.status !== "triage") continue;
    try {
      await issues.enqueue(action.result.id, {}, { kind: "operator", source: actor, threadID: "" });
    } catch (error) {
      console.warn(`[inbox] approved issue #${action.result.id} stays in triage: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
