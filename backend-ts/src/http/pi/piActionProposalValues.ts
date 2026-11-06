/**
 * 提案执行用的取值小工具（从 piActionProposalExecution.ts 拆出）。
 */
import { withIssueAttachmentList } from "../../pi/inbox/attachments.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { getExternalEvent } from "../../db/repositories/externalEvents.ts";
import { getAttentionInboxItem, updateAttentionInboxItemStatus } from "../../db/repositories/intakeRuns.ts";
import {
  approveActionProposal,
  getActionProposal,
  getPiAction,
  updateActionProposalActions,
  type ActionProposalAction,
  type ActionProposalRecord,
  type PiAction
} from "../../db/repositories/pi.ts";
import { createPendingPiAction, recordPiActionAuditEvent } from "../../pi/actions/actionEngine.ts";
import { isInboxProposal, type InboxAutonomyCategory } from "../../pi/actions/inboxAutonomy.ts";
import { recordInboxAutoRun } from "../../pi/actions/inboxAutonomyRecords.ts";
import { decideSourcePermission, type SourcePermissionDecision } from "../../pi/actions/sourcePermissionPolicy.ts";
import { executeApprovedPiAction, resolvePiActionDecision, type PiActionDecisionContext } from "./piActionDecision.ts";
import { HttpError } from "../errors.ts";
import { cleanString, stringList } from "../../util/values.ts";
import type { ExecutionSummary, JsonObject } from "./piActionProposalExecution.ts";

export function markSourceItems(db: RunnerDatabase, proposal: ActionProposalRecord, executions: ExecutionSummary[]): void {
  const status = sourceItemStatus(proposal.actions, executions);
  for (const id of proposal.source_item_ids.map(attentionItemID).filter(Boolean)) {
    if (getAttentionInboxItem(db, id)) updateAttentionInboxItemStatus(db, id, status);
  }
}

export function sourceItemStatus(
  actions: ActionProposalAction[],
  executions: ExecutionSummary[]
): "actioned" | "failed" | "ignored" {
  if (executions.some((item) => item.execution_status === "failed")) return "failed";
  if (actions.length > 0 && actions.every((action) => action.type === "no_action")) {
    return executions.every((item) => item.execution_status === "completed") ? "ignored" : "failed";
  }
  return executions.some((item) => item.execution_status === "completed") ? "actioned" : "failed";
}

export function firstExternalEvent(db: RunnerDatabase, refs: string[]) {
  for (const id of refs.map(externalEventID).filter(Boolean)) {
    const event = getExternalEvent(db, id);
    if (event) return event;
  }
  return null;
}

export function projectID(action: ActionProposalAction, payload: JsonObject): string {
  return cleanString(payload.project_id) || cleanString(action.target_hints.find((hint) => hint.kind === "project")?.id);
}

export function replyText(payload: JsonObject): string {
  return cleanString(payload.content) || cleanString(payload.draft) || cleanString(payload.text) || cleanString(payload.message);
}

export function attentionItemID(value: string): number {
  return refID(value, /^attention_inbox_item:(\d+)$/);
}

export function externalEventID(value: string): number {
  return refID(value, /^external_event:(\d+)$/);
}

export function refID(value: string, pattern: RegExp): number {
  const match = pattern.exec(value);
  return match ? positiveID(match[1]) : 0;
}

export function positiveID(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number.parseInt(cleanString(value), 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

export function objectValue(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
}

export function parseJson(value: string): unknown {
  try { return JSON.parse(value || "{}"); } catch { return {}; }
}

export function firstString(...values: unknown[]): string {
  return values.map(cleanString).find(Boolean) || "";
}
