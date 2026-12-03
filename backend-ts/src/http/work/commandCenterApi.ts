import { freshness, batchAttentionDetails, attentionSummaryFromDetails, attentionDetails, boundedText, requestInput, readInboxAttention, commandCenterResponse, attentionSummary, type COMMAND_CENTER_SECTIONS, COMMAND_CENTER_COMPATIBILITY_POLICY, COMMAND_CENTER_SUMMARY_CONTRACT, attentionIsVisible, ACTIVE_WORK_STATUSES, RECENT_HANDOFF_STATUSES, DEFAULT_LIMIT, MAX_LIMIT } from "./commandCenterAttentionDetails.ts";
import { type InboxReaders, buildCommandCenterInbox, commandCenterInboxReaders } from "./commandCenterInbox.ts";
import { guardianOperationsSnapshot, latestGuardianOperationsReport } from "../../pi/guardian/guardianOperationsDailyReport.ts";
import { handoffHref } from "../../notifications/handoffNotifier.ts";
import type { ReadApiContext } from "../readApiContext.ts";
import { readIssueReadiness } from "../../domain/readiness/contracts.ts";
import { handoffResultText } from "../../domain/handoff/acceptedDelivery.ts";
import { getIssue } from "../../db/repositories/issues.ts";
import { countIssueBackedWorks, listIssueBackedWorks, workIDToIssueID } from "../../domain/work/issueAdapter.ts";
import { listLatestRunsForWorkIDs, type RunView, countRunsByStatus } from "../../db/repositories/runs.ts";
import type { AttentionRecord, AttentionCommand, AttentionTransitionAudit } from "../../domain/attention/contracts.ts";
import { listPersistedAttention, getPersistedAttention, persistAttentionCommand } from "../../domain/attention/persistence.ts";
import { countStoredHandoffs, listStoredHandoffs, type StoredHandoffRecord } from "../../db/repositories/handoffs.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { attachWorkSchedules, type ScheduledWork } from "./workSchedule.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import { eventProjectionStatusForRead } from "../../db/repositories/compactEventSummaryProjection.ts";
import { readWorkSummary } from "../../db/repositories/workSummary.ts";
import { parseObject as safeRecord } from "../../util/json.ts";
import { cleanString } from "../../util/values.ts";
import { piActionGateDiagnostic } from "../../pi/actions/actionGateDiagnostic.ts";
import { resolveAttentionDecision } from "./attentionDecisionService.ts";
import type { Router } from "../router.ts";
import { getActionProposal, getPiAction, getPiApprovalRequest } from "../../db/repositories/pi.ts";
import { soulChangeFields } from "../../app/soulChangeProjection.ts";
import { bt } from "../../i18n/text.ts";
export { attentionHandling, readInboxAttention, attentionIsVisible, COMMAND_CENTER_COMPATIBILITY_POLICY, COMMAND_CENTER_SUMMARY_CONTRACT } from "./commandCenterAttentionDetails.ts";

export type CommandCenterSectionName = typeof COMMAND_CENTER_SECTIONS[number];

export type CommandCenterFreshness = {
  is_stale: boolean;
  queried_at: string;
  source_updated_at: string;
  stale_after_seconds: number;
  state: "current" | "empty" | "stale" | "unknown";
};

export type CommandCenterSectionPayload = {
  counts: Record<string, number>;
  freshness: CommandCenterFreshness;
  operations?: Record<string, unknown>;
  recent_history?: unknown[];
  items?: unknown[];
  links: Record<string, string>;
  summary?: Record<string, unknown>;
};

export type CommandCenterSectionResult = (CommandCenterSectionPayload & { status: "ok" }) | {
  error: { code: "section_unavailable"; message: string };
  freshness: CommandCenterFreshness;
  links: Record<string, string>;
  status: "error";
};

export type CommandCenterSummary = {
  compatibility: typeof COMMAND_CENTER_COMPATIBILITY_POLICY;
  contract: typeof COMMAND_CENTER_SUMMARY_CONTRACT;
  failed_sections: CommandCenterSectionName[];
  generated_at: string;
  limits: { default: number; maximum: number; requested: number };
  partial: boolean;
  requested_sections: CommandCenterSectionName[];
  sections: Partial<Record<CommandCenterSectionName, CommandCenterSectionResult>>;
};

export type SectionInput = { limit: number; now: Date };

export type CommandCenterSectionReader = (input: SectionInput) => CommandCenterSectionPayload;

export type CommandCenterSectionReaders = Record<CommandCenterSectionName, CommandCenterSectionReader>;

export type CommandCenterRouteOptions = {
  now?: () => Date;
  readers?: Partial<CommandCenterSectionReaders>;
  inboxReaders?: Partial<InboxReaders>;
};

export function attentionSection(db: RunnerDatabase, input: SectionInput): CommandCenterSectionPayload {
  const projected = listPersistedAttention(db, { actionLimit: input.limit, now: input.now })
    .filter((item) => attentionIsVisible(item, input.now));
  const details = batchAttentionDetails(db, projected, input.now);
  const piHandling = projected.filter((item) => details.get(item.id)!.handling === "pi_handling");
  const userItems = projected.filter((item) => details.get(item.id)!.handling === "user_action_required");
  const historical = projected.filter((item) => details.get(item.id)!.handling === "historical");
  const items = userItems.slice(0, input.limit);
  const operations = guardianOperationsSnapshot(db, { now: input.now });
  return {
    counts: {
      pi_handling: piHandling.length,
      returned: items.length,
      total: userItems.length,
      resolved_24h: operations.summary.alerts_recovered,
      source_total: userItems.length + piHandling.length,
      historical_hidden: historical.length
    },
    // This section is a request-time read of current authorities. An unchanged
    // queue is not stale data; transport/read failures are reported by the
    // section error envelope instead.
    freshness: freshness(input.now, [input.now.toISOString()], 60),
    items: items.map((item) => attentionSummaryFromDetails(item, details.get(item.id)!)),
    operations: {
      active: piHandling.slice(0, 5).map((item) => attentionSummaryFromDetails(item, details.get(item.id)!)),
      latest_report: latestGuardianOperationsReport(db),
      summary: operations.summary,
      window: operations.window
    },
    recent_history: [
      ...operations.incidents.filter((item) => item.historical === true),
      ...historical.map((item) => historicalAttentionFromDetails(item, details.get(item.id)!))
    ].sort((left, right) => String(right.last_seen_at).localeCompare(String(left.last_seen_at))).slice(0, 5),
    links: { collection: "/api/command-center/summary?sections=attention" }
  };
}

export function activeWorkSection(db: RunnerDatabase, input: SectionInput, context: ReadApiContext): CommandCenterSectionPayload {
  const filter = {
    limit: input.limit,
    offset: 0,
    sort: "updated_at" as const,
    sortOrder: "desc" as const,
    statuses: ACTIVE_WORK_STATUSES
  };
  const works = attachWorkSchedules(context, listIssueBackedWorks(db, filter));
  const runs = listLatestRunsForWorkIDs(db, works.map((work) => work.id));
  const runByWorkID = new Map(runs.map((run) => [run.work_id, run]));
  const sourceTimestamps = works.flatMap((work) => {
    const run = runByWorkID.get(work.id);
    return [work.updated_at, run?.updated_at ?? ""];
  });
  return {
    counts: {
      returned: works.length,
      total: countIssueBackedWorks(db, { statuses: ACTIVE_WORK_STATUSES })
    },
    freshness: freshness(input.now, sourceTimestamps, 15 * 60),
    items: works.map((work) => activeWorkSummary(db, work, runByWorkID.get(work.id))),
    links: { collection: "/api/works", runs: "/api/runs" }
  };
}

export function recentDeliveriesSection(db: RunnerDatabase, input: SectionInput): CommandCenterSectionPayload {
  const filter = { statuses: RECENT_HANDOFF_STATUSES };
  const page = listStoredHandoffs(db, { ...filter, limit: input.limit });
  return {
    counts: {
      returned: page.items.length,
      skipped_invalid: page.skipped_invalid,
      total: countStoredHandoffs(db, filter)
    },
    freshness: freshness(input.now, page.items.map((record) => record.handoff.updated_at), 5 * 60),
    items: page.items.map((record) => handoffSummary(db, record)),
    links: { collection: "/api/handoffs" }
  };
}

export function historicalAttentionSummary(
  db: RunnerDatabase,
  item: AttentionRecord,
  now: Date
): Record<string, unknown> {
  return historicalAttentionFromDetails(item, attentionDetails(db, item, now));
}

function historicalAttentionFromDetails(item: AttentionRecord, details: Record<string, unknown>): Record<string, unknown> {
  return {
    alert_id: item.id,
    historical: true,
    last_seen_at: details.last_seen_at,
    location: details.location,
    state_label: details.state_label,
    title: details.title
  };
}

export function activeWorkSummary(db: RunnerDatabase, work: ScheduledWork, run: RunView | undefined): Record<string, unknown> {
  const issueID = workIDToIssueID(work.id);
  return {
    id: work.id,
    ...(work.schedule ? { schedule: work.schedule } : {}),
    latest_run: run ? runSummary(run) : null,
    links: {
      issue: `/api/issues/${issueID}`,
      project: `/api/projects/${encodeURIComponent(work.owner.project_id)}`,
      runs: `/api/runs?work_id=${encodeURIComponent(work.id)}`,
      self: `/api/works/${encodeURIComponent(work.id)}`
    },
    project_id: work.owner.project_id,
    readiness: readIssueReadiness(db, issueID),
    revision: work.revision,
    status: work.status,
    title: work.title,
    updated_at: work.updated_at
  };
}

export function runSummary(run: RunView): Record<string, unknown> {
  return {
    ended_at: run.ended_at,
    id: run.id,
    phase: run.progress.provider_phase,
    progress: {
      latest: run.progress.latest,
      stalled: run.progress.stalled,
      updated_at: run.progress.updated_at
    },
    provider: run.provider,
    started_at: run.started_at,
    status: run.status,
    updated_at: run.updated_at
  };
}

export function handoffSummary(db: RunnerDatabase, record: StoredHandoffRecord): Record<string, unknown> {
  const handoff = record.handoff;
  const issue = getIssue(db, record.issue_id);
  return {
    delivery: handoff.delivery,
    evidence_count: handoff.evidence_ids.length,
    id: handoff.id,
    issue: issue ? {
      id: issue.id,
      status: issue.status,
      title: issue.title
    } : null,
    links: {
      evidence: `/api/evidence?work_id=${encodeURIComponent(handoff.work_id)}`,
      self: `/api/handoffs/${encodeURIComponent(handoff.id)}`,
      view: handoffHref(handoff.id, handoff.work_id),
      work: `/api/works/${encodeURIComponent(handoff.work_id)}`
    },
    project_id: record.project_id,
    review: handoff.review,
    revision: handoff.revision,
    // 写给主人的结果给全文：summary 会截断，前面还有审计说明。
    result: handoffResultText(handoff.summary),
    risk_count: handoff.risks.length,
    status: handoff.status,
    summary: boundedText(handoff.summary),
    updated_at: handoff.updated_at,
    work_id: handoff.work_id
  };
}

export function buildCommandCenterSummary(
  context: ReadApiContext,
  request: Request,
  options: CommandCenterRouteOptions = {}
): CommandCenterSummary {
  const input = requestInput(request);
  const now = options.now?.() ?? new Date();
  const defaults = commandCenterSectionReaders(context.readDatabase ?? context.database, context);
  const readers = { ...defaults, ...options.readers };
  const sections: Partial<Record<CommandCenterSectionName, CommandCenterSectionResult>> = {};
  const failedSections: CommandCenterSectionName[] = [];
  for (const section of input.sections) {
    sections[section] = readSection(section, readers[section], { limit: input.limit, now });
    if (sections[section]?.status === "error") failedSections.push(section);
  }
  return {
    compatibility: COMMAND_CENTER_COMPATIBILITY_POLICY,
    contract: COMMAND_CENTER_SUMMARY_CONTRACT,
    failed_sections: failedSections,
    generated_at: now.toISOString(),
    limits: { default: DEFAULT_LIMIT, maximum: MAX_LIMIT, requested: input.limit },
    partial: failedSections.length > 0,
    requested_sections: input.sections,
    sections
  };
}

export function commandCenterSectionReaders(db: RunnerDatabase, context: ReadApiContext = { database: db }): CommandCenterSectionReaders {
  return {
    active_work: (input) => activeWorkSection(db, input, context),
    attention: (input) => attentionSection(db, input),
    recent_deliveries: (input) => recentDeliveriesSection(db, input),
    system_health: (input) => systemHealthSection(db, input)
  };
}

export function systemHealthSection(db: RunnerDatabase, input: SectionInput): CommandCenterSectionPayload {
  db.sqlite.query("select 1 as ok").get();
  const runCounts = countRunsByStatus(db);
  const projection = eventProjectionStatusForRead(db);
  const totalRuns = Object.values(runCounts).reduce((total, count) => total + count, 0);
  const unknownWorkStatuses = readWorkSummary(db, { includeProjects: false }).counts.unknown_status_count;
  const degraded = projection.status !== "ready" || unknownWorkStatuses > 0;
  return {
    counts: {
      ...runCounts,
      total: totalRuns
    },
    freshness: freshness(input.now, [input.now.toISOString()], 60),
    links: {
      doctor: "/api/system/doctor",
      runs: "/api/runs",
      status: "/api/system/status"
    },
    summary: {
      database: { status: "ready" },
      warnings: unknownWorkStatuses > 0 ? [{
        code: "work_status_unknown",
        count: unknownWorkStatuses,
        source: "issues.status"
      }] : [],
      event_projection: {
        lag_rows: projection.lag_rows,
        last_event_id: projection.last_event_id,
        source_last_event_id: projection.source_last_event_id,
        status: projection.status,
        updated_at: projection.updated_at
      },
      overall: degraded ? "degraded" : "healthy",
      run_progress: {
        active_runs: runCounts.running + runCounts.recovering,
        projection_mode: "read_through_rebuild",
        recovering_runs: runCounts.recovering,
        source_of_truth: "issue_runs+run_attempts+issue_events"
      }
    }
  };
}

export function compactRecord(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined && item !== ""));
}

export function routeValue(request: Request, before: string): string {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const index = parts.indexOf(before);
  const value = index >= 0 ? parts[index + 1] : "";
  if (!value) throw new HttpError(400, `${before} route value is required`);
  return decodeURIComponent(value);
}

export function readSection(
  section: CommandCenterSectionName,
  reader: CommandCenterSectionReader,
  input: SectionInput
): CommandCenterSectionResult {
  try {
    return { ...reader(input), status: "ok" };
  } catch {
    return {
      error: { code: "section_unavailable", message: `${section} query failed` },
      freshness: unknownFreshness(input.now),
      links: sectionLinks(section),
      status: "error"
    };
  }
}

export function unknownFreshness(now: Date): CommandCenterFreshness {
  return {
    is_stale: true,
    queried_at: now.toISOString(),
    source_updated_at: "",
    stale_after_seconds: 0,
    state: "unknown"
  };
}

export function sectionLinks(section: CommandCenterSectionName): Record<string, string> {
  if (section === "attention") return { collection: "/api/pi/attention-inbox/items" };
  if (section === "active_work") return { collection: "/api/works", runs: "/api/runs" };
  if (section === "recent_deliveries") return { collection: "/api/handoffs" };
  return { status: "/api/system/status" };
}

export function registerCommandCenterRoutes(
  router: Router,
  context: ReadApiContext,
  options: CommandCenterRouteOptions = {}
): void {
  const readDatabase = context.readDatabase ?? context.database;
  router.get("/api/command-center/inbox", (request) => {
    const now = options.now?.() ?? new Date();
    const defaults = commandCenterInboxReaders(readDatabase, () => readInboxAttention(readDatabase, now));
    return json(buildCommandCenterInbox(request, { ...defaults, ...options.inboxReaders }));
  });
  router.get("/api/command-center/summary", (request) => commandCenterResponse(() => (
    buildCommandCenterSummary(context, request, options)
  )));
  router.get("/api/command-center/attention/:id", (request) => attentionDetailResponse(readDatabase, request));
  router.post("/api/command-center/attention/:id/actions/:action", async (request) => (
    attentionCommandResponse(context, request)
  ));
}

export function attentionDetailResponse(db: RunnerDatabase, request: Request): Response {
  const id = routeValue(request, "attention");
  const attention = getPersistedAttention(db, id);
  if (!attention) throw new HttpError(404, "Attention not found");
  return json({
    attention: attentionSummary(db, attention),
    decisions: attentionDecisionDetails(db, attention)
  });
}

export async function attentionCommandResponse(context: ReadApiContext, request: Request): Promise<Response> {
  const id = routeValue(request, "attention");
  const action = routeValue(request, "actions");
  const current = getPersistedAttention(context.database, id);
  if (!current) throw new HttpError(404, "Attention not found");
  const body = await parseJsonBody(request);
  if (action !== "acknowledge" && action !== "snooze") {
    const object = objectValue(body, "Attention decision body");
    const decision = await resolveAttentionDecision(context, {
      action, request,
      body: object,
      relatedRefs: current.related_refs,
      sourceRefs: current.source_refs
    });
    const refreshed = getPersistedAttention(context.database, id);
    return json({ attention: refreshed ? attentionSummary(context.database, refreshed) : null, decision });
  }
  const command = attentionCommandInput(action, body);
  try {
    const result = persistAttentionCommand(context.database, id, command);
    return json({ attention: attentionSummary(context.database, result.attention), mutation: { audit_event: result.audit_event, replayed: false } });
  } catch (error) {
    throw new HttpError(409, error instanceof Error ? error.message : "Attention command failed");
  }
}

export function attentionDecisionDetails(db: RunnerDatabase, attention: AttentionRecord): Array<Record<string, unknown>> {
  const details: Array<Record<string, unknown>> = [];
  for (const source of attention.source_refs) {
    if (source.authority === "pi_approval_requests") {
      const approval = getPiApprovalRequest(db, source.local_id);
      if (approval) details.push({
        gate: {
          authorization_source: "provider_callback",
          blocked_layer: "provider_execution_policy",
          can_approve: ["pending", "delivered", "resolve_failed"].includes(approval.status),
          decision: "ask",
          expires_at: "",
          freshness: ["pending", "delivered", "resolve_failed"].includes(approval.status) ? "current" : "terminal",
          reason: approval.summary || approval.request_summary || bt("b.http.work.commandCenterApi.1"),
          reason_code: "provider_tool_approval_required",
          scope: compactRecord({ project_id: approval.project_id, run_id: approval.run_id || approval.session_id }),
          user_action: bt("b.http.work.commandCenterApi.2")
        },
        kind: "provider_approval",
        ref: `approval:${approval.approval_id}`,
        request_type: approval.request_type,
        risk: approval.risk,
        status: approval.status,
        summary: approval.summary || approval.request_summary,
        provider: approval.provider,
        project_id: approval.project_id,
        run_id: approval.run_id || approval.session_id
      });
    }
    if (source.authority === "pi_actions") {
      const action = getPiAction(db, source.local_id);
      if (action) {
        const payload = safeRecord(action.payload_json);
        details.push({
        action_type: action.action_type,
        ...soulChangeFields(db, action),
        ...(cleanString(payload.always_allow_program) ? { always_allow_program: cleanString(payload.always_allow_program) } : {}),
        capability_id: cleanString(payload.capability_id),
        expires_at: action.lease_expires_at,
        gate: piActionGateDiagnostic(db, action),
        gate_decision: action.gate_decision,
        gate_reason: action.gate_reason,
        kind: "pi_action",
        ref: `pi_action:${action.id}`,
        risk: action.risk_level,
        project_id: action.project_id,
        status: action.status,
        summary: action.rationale || action.action_type
      });
      }
    }
  }
  for (const ref of attention.related_refs.filter((value) => value.startsWith("proposal:"))) {
    const proposal = getActionProposal(db, ref.slice("proposal:".length));
    if (!proposal) continue;
    details.push({
      actions: proposal.actions.map((action) => ({
        id: action.id,
        requires_approval: action.requires_approval,
        risk: action.risk,
        status: action.execution_status || "pending",
        summary: action.summary,
        type: action.type
      })),
      gate: {
        authorization_source: "source_policy",
        blocked_layer: "source_policy",
        can_approve: proposal.status === "proposed",
        decision: "ask",
        expires_at: "",
        freshness: proposal.status === "proposed" ? "current" : "terminal",
        reason: proposal.summary,
        reason_code: "source_proposal_approval_required",
        scope: {},
        user_action: bt("b.http.work.commandCenterApi.3")
      },
      kind: "proposal",
      ref,
      risk: proposal.actions.some((action) => action.risk === "high") ? "high" :
        proposal.actions.some((action) => action.risk === "medium") ? "medium" : "low",
      status: proposal.status,
      summary: proposal.summary
    });
  }
  return details;
}

export function attentionCommandInput(action: "acknowledge" | "snooze", value: unknown): AttentionCommand {
  const body = objectValue(value, "Attention command body");
  const expectedRevision = body.expected_revision;
  if (typeof expectedRevision !== "number" || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw new HttpError(400, "expected_revision must be a non-negative integer");
  }
  const audit = objectValue(body.audit, "audit") as AttentionTransitionAudit;
  if (!audit.actor || !audit.gate || typeof audit.event_id !== "string" || typeof audit.reason !== "string" ||
      typeof audit.correlation_id !== "string" || typeof audit.occurred_at !== "string") {
    throw new HttpError(400, "invalid Attention audit");
  }
  if (action === "snooze" && typeof body.snoozed_until !== "string") {
    throw new HttpError(400, "snoozed_until is required for snooze");
  }
  return {
    action,
    audit,
    expected_revision: expectedRevision,
    ...(action === "snooze" ? { snoozed_until: body.snoozed_until as string } : {})
  };
}

export function objectValue(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new HttpError(400, `${label} must be an object`);
  return value as Record<string, unknown>;
}
