import { parseObject as safeRecord } from "../../util/json.ts";
import { cleanString, validTimestamp } from "../../util/values.ts";
import type { WorkStatus } from "../../domain/work/contracts.ts";
import type { AttentionRecord } from "../../domain/attention/contracts.ts";
import { type PiAction, getPiAction, getPiGuardianAlert } from "../../db/repositories/pi.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import type { CommandCenterSectionName, CommandCenterFreshness } from "./commandCenterApi.ts";
import { isInboxOwnedAttention } from "./commandCenterInboxItems.ts";
import type { InboxItem } from "./commandCenterInbox.ts";
import { guardianAlertPresentation } from "../../pi/guardian/guardianAlertPresentation.ts";
import { json } from "../errors.ts";
import { listPersistedAttention } from "../../domain/attention/persistence.ts";
import { loadAttentionDetailSources, type AttentionDetailSources } from "./attentionDetailSources.ts";
import { soulChangeFields } from "../../app/soulChangeProjection.ts";
import { bt } from "../../i18n/text.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { getInboxReviewTarget } from "../../pi/inbox/reviewTarget.ts";

export const COMMAND_CENTER_SUMMARY_CONTRACT = "xw.command-center.summary.v1" as const;

export const COMMAND_CENTER_COMPATIBILITY_POLICY = {
  attention_command_audit_authority: "attention_command_events-append-only-overlay",
  attention_read_authority: "authoritative-attention-approval-and-pi-action-adapters-with-command-overlay",
  dual_read: "none-request-time-projection-over-current-authorities",
  dual_write: "none-legacy-facts-remain-single-writer",
  final_removal_gate: "P11.03/P11.09-and-G7-and-one-release-zero-legacy-mutation-consumers-with-backup-restore",
  handoff_read_authority: "issue_events:handoff.*.v1",
  rollback: "unregister-command-center-route-and-restore-bounded-legacy-Dashboard-reads-without-data-migration",
  run_read_authority: "issue_runs+run_attempts+issue_events-read-through-progress",
  readiness_read_authority: "issues.status+work_relations+issue_events:evidence.recorded.v1-request-time-projection",
  work_read_authority: "issues-via-Work-adapter"
} as const;

export const COMMAND_CENTER_SECTIONS = [
  "attention",
  "active_work",
  "recent_deliveries",
  "system_health"
] as const;

export const DEFAULT_LIMIT = 10;

export const MAX_LIMIT = 25;

export const SUMMARY_TEXT_LIMIT = 320;

export const ACTIVE_WORK_STATUSES: WorkStatus[] = ["todo", "in_progress", "needs_user"];

export const RECENT_HANDOFF_STATUSES = ["draft", "ready", "delivered"];

export function attentionIsVisible(item: AttentionRecord, now: Date): boolean {
  if (item.status !== "open" && item.status !== "waiting") return false;
  if (!item.snoozed_until) return true;
  const until = Date.parse(item.snoozed_until);
  return !Number.isFinite(until) || until <= now.getTime();
}

export function piActionAttentionDetails(
  db: RunnerDatabase, action: PiAction, item: AttentionRecord, now: Date
): Record<string, unknown> {
  return piActionAttentionDetailsFromSources(action, item, now, piActionTarget(db, action), piActionNotificationStatus(db, action.id));
}

export function piActionAttentionDetailsFromSources(
  action: PiAction, item: AttentionRecord, now: Date,
  target: ReturnType<typeof piActionTarget>, notification: ReturnType<typeof piActionNotificationStatus>
): Record<string, unknown> {
  const location = [
    action.project_id ? bt("b.http.work.commandCenterAttentionDetails.1", { project_id: action.project_id }) : bt("b.http.work.commandCenterAttentionDetails.2"),
    target.issueID > 0 ? `Issue #${target.issueID}` : "",
    action.action_type ? bt("b.http.work.commandCenterAttentionDetails.3", { action_type: action.action_type }) : ""
  ].filter(Boolean).join(" · ");
  if (piActionIsHistorical(action, target.issueStatus)) {
    return {
      active: false,
      component: "Action Gate",
      description: bt("b.http.work.commandCenterAttentionDetails.5", { value: target.issueStatus || bt("b.http.work.commandCenterAttentionDetails.4") }),
      diagnostic: item.summary,
      first_seen_at: item.created_at,
      handling: "historical",
      historical: true,
      last_seen_at: target.updatedAt || item.updated_at,
      location,
      pi_action: bt("b.http.work.commandCenterAttentionDetails.6"),
      pi_can_handle: false,
      requires_user: false,
      state_label: bt("b.http.work.commandCenterAttentionDetails.7"),
      title: bt("b.http.work.commandCenterAttentionDetails.8"),
      user_action: bt("b.http.work.commandCenterAttentionDetails.9"),
      source: "pi_actions"
    };
  }
  const snoozedUntil = Date.parse(action.snoozed_until);
  const piWaiting = action.status === "snoozed" && (
    (Number.isFinite(snoozedUntil) && snoozedUntil > now.getTime()) ||
    action.gate_reason === "recovery cooldown has not elapsed"
  );
  if (piWaiting) {
    return {
      active: true,
      component: bt("b.http.work.commandCenterAttentionDetails.10"),
      description: bt("b.http.work.commandCenterAttentionDetails.11"),
      diagnostic: item.summary,
      first_seen_at: item.created_at,
      handling: "pi_handling",
      historical: false,
      last_seen_at: item.updated_at,
      location,
      pi_action: bt("b.http.work.commandCenterAttentionDetails.12"),
      pi_can_handle: true,
      requires_user: false,
      state_label: bt("b.http.work.commandCenterAttentionDetails.13"),
      title: bt("b.http.work.commandCenterAttentionDetails.14"),
      user_action: bt("b.http.work.commandCenterAttentionDetails.9"),
      source: "pi_actions"
    };
  }
  return {
    active: true,
    component: "Action Gate",
    description: notification.delivery === "sent"
      ? bt("b.http.work.commandCenterAttentionDetails.15", { action_type: action.action_type })
      : notification.delivery === "failed"
        ? bt("b.http.work.commandCenterAttentionDetails.16", { action_type: action.action_type })
        : bt("b.http.work.commandCenterAttentionDetails.17", { action_type: action.action_type }),
    diagnostic: item.summary,
    first_seen_at: item.created_at,
    handling: "user_action_required",
    historical: false,
    last_seen_at: item.updated_at,
    location,
    notification,
    pi_action: bt("b.http.work.commandCenterAttentionDetails.19", { value: action.gate_reason || bt("b.http.work.commandCenterAttentionDetails.18") }),
    pi_can_handle: false,
    requires_user: true,
    state_label: notification.delivery === "sent"
      ? bt("b.http.work.commandCenterAttentionDetails.20")
      : notification.delivery === "failed" ? bt("b.http.work.commandCenterAttentionDetails.21") : bt("b.http.work.commandCenterAttentionDetails.22"),
    ...(["memory.update", "memory.forget"].includes(action.action_type) ? { memory_mutation: true } : {}),
    title: ["memory.update", "memory.forget"].includes(action.action_type) ? action.rationale.split("\n")[0] : action.action_type === "host.shell_exec" ? bt("b.http.work.commandCenterAttentionDetails.23")
      : action.action_type === "mcp.server.install" ? bt("b.http.work.commandCenterAttentionDetails.24", { mcpInstallName: mcpInstallName(action.payload_json) })
      : action.action_type === "mcp.tool.call" ? bt("b.http.work.commandCenterAttentionDetails.25", { mcpToolLabel: mcpToolLabel(action.payload_json) }) : bt("b.http.work.commandCenterAttentionDetails.26", { action_type: action.action_type }),
    ...(action.action_type === "host.shell_exec" ? alwaysAllowField(action.payload_json) : {}),
    user_action: bt("b.http.work.commandCenterAttentionDetails.27"),
    source: "pi_actions"
  };
}

export function piActionNotificationStatus(
  db: RunnerDatabase,
  actionID: string
): { delivery: "failed" | "missing" | "queued" | "sent"; error: string; state: string } {
  const row = db.sqlite.query<ActionNotificationRow, [string]>(`
    select intent.state, intent.error, intent.sent_outbox_id,
      outbox.status as outbox_status, outbox.last_error as outbox_error
    from pi_notification_intents intent
    left join sync_outbox outbox on outbox.id=intent.sent_outbox_id
    where intent.kind='pi_action_pending' and intent.source_event_id=?
    order by intent.created_at desc, intent.id desc limit 1
  `).get(actionID);
  return projectActionNotification(row);
}

export type ActionNotificationRow = {
  error: string; outbox_error: string | null; outbox_status: string | null;
  sent_outbox_id: number; state: string;
};
export function projectActionNotification(row: ActionNotificationRow | null): ReturnType<typeof piActionNotificationStatus> {
  if (!row) return { delivery: "missing", error: "notification_intent_missing", state: "missing" };
  if (row.state === "sent" && row.outbox_status === "sent") {
    return { delivery: "sent", error: "", state: row.state };
  }
  if (row.state === "failed" || row.outbox_status === "failed" || row.error !== "") {
    return { delivery: "failed", error: cleanString(row.outbox_error) || row.error, state: row.state };
  }
  return { delivery: "queued", error: "", state: row.state };
}

export function piActionTarget(
  db: RunnerDatabase,
  action: PiAction
): { issueID: number; issueStatus: string; updatedAt: string } {
  const payload = safeRecord(action.payload_json);
  let issueID = positiveID(action.issue_id) || positiveID(payload.issue_id);
  if (issueID <= 0) {
    const providerSessionID = cleanString(payload.provider_session_id);
    const session = providerSessionID ? db.sqlite.query<{ issue_id: number }, [string]>(`
      select issue_id from agent_sessions where provider_session_id=? order by updated_at desc limit 1
    `).get(providerSessionID) : null;
    issueID = positiveID(session?.issue_id);
  }
  if (issueID <= 0) return { issueID: 0, issueStatus: "", updatedAt: "" };
  const issue = db.sqlite.query<{ status: string; updated_at: string }, [number]>(
    "select status, updated_at from issues where id=?"
  ).get(issueID);
  return { issueID, issueStatus: cleanString(issue?.status), updatedAt: cleanString(issue?.updated_at) };
}

export function piActionIsHistorical(action: PiAction, issueStatus: string): boolean {
  if (!new Set(["done", "cancelled"]).has(issueStatus)) return false;
  return new Set([
    "issue.retry", "issue.retry_after", "issue.state_repair",
    "session.resume_followup", "session.steer"
  ]).has(action.action_type);
}

export function positiveID(value: unknown): number {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : 0;
}

/** host_shell 待批卡：能「以后都允许」时带上程序名，卡片投影直接用，不再逐条查动作。 */
function alwaysAllowField(payloadJSON: string): { always_allow_program?: string } {
  try {
    const program = (JSON.parse(payloadJSON) as Record<string, unknown>).always_allow_program;
    return typeof program === "string" && program ? { always_allow_program: program } : {};
  } catch { return {}; }
}

function mcpInstallName(payloadJSON: string): string {
  try { return cleanString((JSON.parse(payloadJSON) as Record<string, unknown>).name) || "MCP server"; } catch { return "MCP server"; }
}

function mcpToolLabel(payloadJSON: string): string {
  try { return cleanString((JSON.parse(payloadJSON) as Record<string, unknown>).capability_id).replace(":tool:", " / ") || ""; } catch { return ""; }
}

export function readInboxAttention(db: RunnerDatabase, now: Date): InboxItem[] {
  const items = listPersistedAttention(db, { unbounded: true, visibleInboxOnly: true, now })
    .filter(item => !isInboxOwnedAttention(item) && attentionIsVisible(item, now));
  const details = batchAttentionDetails(db, items, now);
  return items.filter(item => details.get(item.id)!.handling === "user_action_required")
    .map(item => {
      const refs = [...item.related_refs, ...item.source_refs.flatMap(ref => ref.correlation_refs)];
      const issue = refs.map(ref => /^issue:([1-9]\d*)$/.exec(ref)?.[1]).find(Boolean);
      const work = refs.find(ref => /^work:xw:work:issues:[1-9]\d*$/.test(ref));
      return {
        key: `attention:${item.id}`, source: "attention", actionable: true,
        occurred_at: item.updated_at, attention_id: item.id,
        work_id: work?.slice(5) ?? (issue ? `xw:work:issues:${issue}` : null),
        project_id: item.owner.kind === "project" ? item.owner.project_id : null,
        attention: attentionSummaryFromDetails(item, details.get(item.id)!)
      };
    });
}

export function attentionSummary(db: RunnerDatabase, item: AttentionRecord, now = new Date()): Record<string, unknown> {
  return attentionSummaryFromDetails(item, attentionDetails(db, item, now));
}

export function attentionSummaryFromDetails(item: AttentionRecord, details: Record<string, unknown>): Record<string, unknown> {
  const primary = item.source_refs[0];
  return {
    created_at: item.created_at,
    id: item.id,
    links: {
      action: `/api/command-center/attention/${encodeURIComponent(item.id)}/actions`,
      self: attentionSourceLink(primary.authority, primary.local_id),
      view: primary.authority === "attention_inbox_items" ? "#/attention-inbox" : "#/command-center"
    },
    details,
    next_action: item.next_action,
    priority: item.priority,
    required_actor: item.required_actor,
    revision: item.revision,
    snoozed_until: item.snoozed_until,
    source_refs: item.source_refs,
    status: item.status,
    summary: details.memory_mutation === true ? item.summary : boundedText(item.summary),
    type: item.type,
    updated_at: item.updated_at,
    severity: item.severity
  };
}

export function attentionHandling(db: RunnerDatabase, item: AttentionRecord, now: Date): string {
  return attentionDetails(db, item, now).handling as string;
}

export function attentionDetails(db: RunnerDatabase, item: AttentionRecord, now: Date): Record<string, unknown> {
  return attentionDetailsFromSources(db, item, now);
}

function attentionDetailsFromSources(db: RunnerDatabase, item: AttentionRecord, now: Date, sources?: AttentionDetailSources): Record<string, unknown> {
  const guardianRef = item.source_refs.find((ref) => ref.authority === "pi_guardian_alerts");
  const guardian = guardianRef ? (sources ? sources.guardians.get(guardianRef.local_id) ?? null : getPiGuardianAlert(db, guardianRef.local_id)) : null;
  if (guardian) {
    return {
      ...guardianAlertPresentation(guardian, now),
      diagnostic: item.summary,
      reason_code: item.reason_code,
      source: bt("b.http.work.commandCenterAttentionDetails.28")
    };
  }
  const actionRef = item.source_refs.find((ref) => ref.authority === "pi_actions");
  const action = actionRef ? (sources ? sources.actions.get(actionRef.local_id) ?? null : getPiAction(db, actionRef.local_id)) : null;
  if (action) return { ...soulChangeFields(db, action), ...(sources
    ? piActionAttentionDetailsFromSources(action, item, now, sources.targets.get(action.id)!, sources.notifications.get(action.id)!)
    : piActionAttentionDetails(db, action, item, now)) };
  const projectID = item.owner.kind === "project" ? item.owner.project_id : "";
  const reviewRef = item.reason_code === "inbox_needs_review"
    ? item.source_refs.find(ref => ref.authority === "attention_inbox_items") : undefined;
  const reviewId = positiveID(reviewRef?.local_id);
  const review = reviewId ? getInboxReviewTarget(db, reviewId) : null;
  const reviewChat = review ? getInboxChat(db, review.chatId) : null;
  return {
    active: item.status !== "resolved" && item.status !== "dismissed",
    component: attentionComponent(item.type),
    description: attentionDescription(item.type),
    diagnostic: item.summary,
    first_seen_at: item.created_at,
    handling: "user_action_required",
    historical: false,
    last_seen_at: item.updated_at,
    location: projectID ? bt("b.http.work.commandCenterAttentionDetails.29", { projectID }) : bt("b.http.work.commandCenterAttentionDetails.2"),
    pi_action: bt("b.http.work.commandCenterAttentionDetails.30"),
    pi_can_handle: false,
    requires_user: true,
    state_label: bt("b.http.work.commandCenterAttentionDetails.31"),
    title: attentionTitle(item.type, item.summary),
    user_action: attentionUserAction(item.type),
    source: item.source_refs[0]?.authority ?? "Attention",
    ...(reviewRef ? {
      component: bt("b.http.work.commandCenterAttentionDetails.32"),
      title: bt("b.http.work.commandCenterAttentionDetails.33"),
      description: item.summary === "invalid_output" ? bt("b.http.work.commandCenterAttentionDetails.34") : bt("b.http.work.commandCenterAttentionDetails.35"),
      user_action: bt("b.http.work.commandCenterAttentionDetails.36"),
      pi_action: bt("b.http.work.commandCenterAttentionDetails.37"),
      ...(reviewChat && review ? { inbox_review: {
        attention_item_id: reviewId, chat_id: reviewChat.id,
        chat_label: reviewChat.label || reviewChat.chat_key, message_count: review.eventIds.length
      } } : {})
    } : {})
  };
}

export function attentionComponent(type: string): string {
  if (type === "approval_required") return "Action Gate";
  if (type === "input_required") return bt("b.http.work.commandCenterAttentionDetails.38");
  if (type === "verification_required") return bt("b.http.work.commandCenterAttentionDetails.39");
  if (type === "connection_issue") return bt("b.http.work.commandCenterAttentionDetails.40");
  return "Work Runtime";
}

export function attentionDescription(type: string): string {
  if (type === "approval_required") return bt("b.http.work.commandCenterAttentionDetails.41");
  if (type === "input_required") return bt("b.http.work.commandCenterAttentionDetails.42");
  if (type === "verification_required") return bt("b.http.work.commandCenterAttentionDetails.43");
  if (type === "connection_issue") return bt("b.http.work.commandCenterAttentionDetails.44");
  return bt("b.http.work.commandCenterAttentionDetails.45");
}

export function attentionTitle(type: string, summary: string): string {
  if (type === "approval_required") return bt("b.http.work.commandCenterAttentionDetails.46");
  if (type === "input_required") return bt("b.http.work.commandCenterAttentionDetails.47");
  if (type === "verification_required") return bt("b.http.work.commandCenterAttentionDetails.48");
  if (type === "connection_issue") return bt("b.http.work.commandCenterAttentionDetails.49");
  return boundedText(summary);
}

export function attentionUserAction(type: string): string {
  if (type === "approval_required") return bt("b.http.work.commandCenterAttentionDetails.50");
  if (type === "input_required") return bt("b.http.work.commandCenterAttentionDetails.51");
  if (type === "verification_required") return bt("b.http.work.commandCenterAttentionDetails.52");
  if (type === "connection_issue") return bt("b.http.work.commandCenterAttentionDetails.53");
  return bt("b.http.work.commandCenterAttentionDetails.54");
}

export function attentionSourceLink(authority: string, localID: string): string {
  if (authority === "attention_inbox_items") return `/api/pi/attention-inbox/items/${encodeURIComponent(localID)}`;
  if (authority === "pi_guardian_alerts") return `/api/pi/guardian/alerts/${encodeURIComponent(localID)}`;
  if (authority === "pi_approval_requests") return "/api/pi/approval-requests?status=open";
  return "/api/issues";
}

export function requestInput(request: Request): { limit: number; sections: CommandCenterSectionName[] } {
  const params = new URL(request.url).searchParams;
  const rawLimit = params.get("limit")?.trim() ?? "";
  const limit = rawLimit === "" ? DEFAULT_LIMIT : Number(rawLimit);
  if (!Number.isSafeInteger(limit) || limit <= 0 || limit > MAX_LIMIT) {
    throw new CommandCenterHttpError(400, "invalid_limit", `limit must be an integer from 1 to ${MAX_LIMIT}`);
  }
  const rawSections = params.getAll("sections").flatMap((value) => value.split(","))
    .map((value) => value.trim()).filter(Boolean);
  const sections = rawSections.length === 0
    ? [...COMMAND_CENTER_SECTIONS]
    : [...new Set(rawSections.map(commandCenterSection))];
  return { limit, sections };
}

export function commandCenterSection(value: string): CommandCenterSectionName {
  if (COMMAND_CENTER_SECTIONS.includes(value as CommandCenterSectionName)) return value as CommandCenterSectionName;
  throw new CommandCenterHttpError(400, "invalid_section", `unknown Command Center section: ${value}`);
}

export function freshness(now: Date, timestamps: string[], staleAfterSeconds: number): CommandCenterFreshness {
  const sourceUpdatedAt = timestamps.filter(validTimestamp).sort().at(-1) ?? "";
  if (sourceUpdatedAt === "") {
    return {
      is_stale: false,
      queried_at: now.toISOString(),
      source_updated_at: "",
      stale_after_seconds: staleAfterSeconds,
      state: "empty"
    };
  }
  const stale = now.getTime() - Date.parse(sourceUpdatedAt) > staleAfterSeconds * 1000;
  return {
    is_stale: stale,
    queried_at: now.toISOString(),
    source_updated_at: sourceUpdatedAt,
    stale_after_seconds: staleAfterSeconds,
    state: stale ? "stale" : "current"
  };
}

export function boundedText(value: string): string {
  return value.length <= SUMMARY_TEXT_LIMIT ? value : `${value.slice(0, SUMMARY_TEXT_LIMIT - 1)}…`;
}

export class CommandCenterHttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export async function commandCenterResponse(read: () => unknown | Promise<unknown>): Promise<Response> {
  try {
    return json(await read());
  } catch (error) {
    if (error instanceof CommandCenterHttpError) {
      return json({ code: error.code, message: error.message }, { status: error.status });
    }
    throw error;
  }
}

export function batchAttentionDetails(db: RunnerDatabase, items: AttentionRecord[], now: Date): Map<string, Record<string, unknown>> {
  const sources = loadAttentionDetailSources(db, items);
  return new Map(items.map((item) => [item.id, attentionDetailsFromSources(db, item, now, sources)]));
}
