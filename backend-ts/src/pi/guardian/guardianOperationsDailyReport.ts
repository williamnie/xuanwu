import type { RunnerDatabase } from "../../db/database.ts";
import {
  createPiReportRecord,
  getPiNotificationPreference,
  listPiGuardianAlerts,
  listPiReportRecords,
  readProjectPiPolicy
} from "../../db/repositories/pi.ts";
import type { PiGuardianAlert } from "../../db/repositories/pi/guardianAlerts.ts";
import { routeNotification, type NotificationRoute } from "../../notifications/unifiedNotificationPipeline.ts";
import { guardianIncidentFirstSeenAt } from "../../observability/processGroupMemory.ts";
import { guardianAlertPresentation } from "./guardianAlertPresentation.ts";
import { resolvePiNotificationPreference } from "../notifications/notificationPreferenceResolver.ts";
import { cleanString } from "../../util/values.ts";
import { bt } from "../../i18n/text.ts";

type GuardianOperationsSummary = {
  active_pi_handling: number;
  active_user_action_required: number;
  alerts_detected: number;
  alerts_recovered: number;
  issue_retries_recovered: number;
  session_recoveries: number;
};

type GuardianOperationsSnapshot = {
  generated_at: string;
  incidents: Array<Record<string, unknown>>;
  project_id: string;
  summary: GuardianOperationsSummary;
  window: { since: string; until: string };
};

export type GuardianOperationsDailyReportResult = {
  generated: number;
  queued: number;
  scanned: number;
  skipped: number;
};

type RouteRow = {
  preference_id: string;
  project_id: string;
  target_channel: string;
  target_chat_id: string;
  target_message_id: string;
  target_thread_id: string;
  updated_at: string;
};

const DEFAULT_DAILY_AT = "09:00";
const REPORT_TYPE = "daily_operations_digest";
const REPORT_SOURCE = "pi_guardian_scheduler";

export function guardianOperationsSnapshot(
  db: RunnerDatabase,
  input: { now?: Date; projectID?: string; since?: string; until?: string } = {}
): GuardianOperationsSnapshot {
  const now = input.now ?? new Date();
  const until = validTimestamp(input.until) || now.toISOString();
  const since = validTimestamp(input.since) || new Date(Date.parse(until) - 24 * 60 * 60_000).toISOString();
  const projectID = cleanString(input.projectID);
  const alerts = listPiGuardianAlerts(db).filter((alert) => scopeMatches(alert, projectID, input.projectID === undefined));
  // Acknowledged incidents remain in the source until recovery, but the user
  // explicitly asked not to be reminded again. Keep them out of current action
  // counts while recovery maintenance continues to reconcile them.
  const active = alerts.filter((alert) => alert.status === "open");
  const presentations = active.map((alert) => ({ alert, presentation: guardianAlertPresentation(alert, new Date(until)) }));
  const detected = alerts.filter((alert) => inWindow(guardianIncidentFirstSeenAt(alert), since, until));
  const recovered = alerts.filter((alert) => alert.status === "resolved" && inWindow(alert.updated_at, since, until));
  const recoveryCounts = recoveryCountsInWindow(db, projectID, since, until);
  return {
    generated_at: now.toISOString(),
    incidents: incidentRows([...recovered, ...detected], new Date(until)),
    project_id: projectID,
    summary: {
      active_pi_handling: presentations.filter((item) => item.presentation.handling === "pi_handling").length,
      active_user_action_required: presentations.filter((item) => item.presentation.requires_user).length,
      alerts_detected: detected.length,
      alerts_recovered: recovered.length,
      issue_retries_recovered: recoveryCounts.issueRetries,
      session_recoveries: recoveryCounts.sessions
    },
    window: { since, until }
  };
}

export function queueGuardianOperationsDailyReports(
  db: RunnerDatabase,
  input: { now?: Date } = {}
): GuardianOperationsDailyReportResult {
  const now = input.now ?? new Date();
  const routes = latestProjectRoutes(db, now);
  const result: GuardianOperationsDailyReportResult = {
    generated: 0,
    queued: 0,
    scanned: routes.length,
    skipped: 0
  };
  for (const target of routes) {
    const policy = readProjectPiPolicy(db, target.row.project_id);
    const dailyAt = reportTime(db, target.row.preference_id);
    const stamp = localStamp(now, policy.timezone);
    if (stamp.time < dailyAt || reportExists(db, target.row.project_id, stamp.date)) {
      result.skipped += 1;
      continue;
    }
    const snapshot = guardianOperationsSnapshot(db, {
      now,
      projectID: target.row.project_id,
      since: new Date(now.getTime() - 24 * 60 * 60_000).toISOString(),
      until: now.toISOString()
    });
    const reportKey = `pi-operations-daily:${target.row.project_id || "global"}:${stamp.date}`;
    const routed = routeNotification(db, {
      content: formatGuardianOperationsDailyReport(snapshot, stamp.date),
      decision: "send_now",
      deepLink: "#/command-center",
      idempotencyKey: reportKey,
      kind: REPORT_TYPE,
      notificationType: "pi_operations_daily_digest",
      now,
      payload: { bucket: stamp.date, ...snapshot },
      projectID: target.row.project_id,
      routes: [target.route],
      severity: "info",
      sourceEventID: reportKey,
      sourceEventType: "pi.operations.daily_digest",
      summary: bt("b.pi.guardian.guardianOperationsDailyReport.1", { date: stamp.date })
    })[0];
    if (!routed) {
      result.skipped += 1;
      continue;
    }
    createPiReportRecord(db, {
      body_json: JSON.stringify({ bucket: stamp.date, notification_intent_id: routed.intent.id, ...snapshot }),
      project_id: target.row.project_id,
      since_at: snapshot.window.since,
      source: REPORT_SOURCE,
      status: "generated",
      summary_json: JSON.stringify(snapshot.summary),
      type: REPORT_TYPE,
      until_at: snapshot.window.until
    });
    result.generated += 1;
    if (routed.queued || routed.intent.state === "sent" || routed.intent.state === "agent_pending") result.queued += 1;
  }
  return result;
}

export function latestGuardianOperationsReport(
  db: RunnerDatabase,
  projectID = ""
): Record<string, unknown> | null {
  const record = listPiReportRecords(db, projectID ? { projectId: projectID, type: REPORT_TYPE } : { type: REPORT_TYPE })[0];
  if (!record) return null;
  return {
    generated_at: record.generated_at,
    id: record.id,
    project_id: record.project_id,
    summary: parseRecord(record.summary_json),
    type: record.type,
    window: { since: record.since_at, until: record.until_at }
  };
}

export function formatGuardianOperationsDailyReport(snapshot: GuardianOperationsSnapshot, bucket: string): string {
  const value = snapshot.summary;
  const scope = snapshot.project_id ? bt("b.pi.guardian.guardianOperationsDailyReport.2", { project_id: snapshot.project_id }) : bt("b.pi.guardian.guardianOperationsDailyReport.3");
  const lines = [
    bt("b.pi.guardian.guardianOperationsDailyReport.4", { bucket, scope }),
    bt("b.pi.guardian.guardianOperationsDailyReport.5", { alerts_detected: value.alerts_detected, alerts_recovered: value.alerts_recovered }),
    bt("b.pi.guardian.guardianOperationsDailyReport.6", { session_recoveries: value.session_recoveries, issue_retries_recovered: value.issue_retries_recovered }),
    value.active_user_action_required > 0
      ? bt("b.pi.guardian.guardianOperationsDailyReport.7", { active_user_action_required: value.active_user_action_required })
      : bt("b.pi.guardian.guardianOperationsDailyReport.8"),
    value.active_pi_handling > 0 ? bt("b.pi.guardian.guardianOperationsDailyReport.9", { active_pi_handling: value.active_pi_handling }) : bt("b.pi.guardian.guardianOperationsDailyReport.10")
  ];
  return lines.join("\n");
}

function latestProjectRoutes(db: RunnerDatabase, now: Date): Array<{ route: NotificationRoute; row: RouteRow }> {
  const rows = db.sqlite.query<RouteRow, []>(`
    select project_id, preference_id, target_channel, target_chat_id,
      target_thread_id, target_message_id, updated_at
    from pi_notification_intents
    where target_channel<>'' and (target_chat_id<>'' or target_thread_id<>'' or target_message_id<>'')
    order by updated_at desc, created_at desc, id desc limit 500
  `).all();
  const selected = new Map<string, RouteRow>();
  for (const row of rows) {
    if (!selected.has(row.project_id) && operationsDailyReportEnabled(db, row, now)) {
      selected.set(row.project_id, row);
    }
  }
  return [...selected.values()].map((row) => ({
    route: {
      channel: row.target_channel,
      chatID: row.target_chat_id,
      messageID: row.target_message_id,
      threadID: row.target_thread_id
    },
    row
  }));
}

function operationsDailyReportEnabled(db: RunnerDatabase, row: RouteRow, now: Date): boolean {
  if (row.preference_id === "") return false;
  const resolved = resolvePiNotificationPreference(db, {
    projectID: row.project_id,
    referenceTime: now.toISOString()
  });
  return resolved.preferenceID === row.preference_id &&
    resolved.effective.digest_policy.operations_daily_report === true;
}

function reportTime(db: RunnerDatabase, preferenceID: string): string {
  const preference = getPiNotificationPreference(db, preferenceID);
  const dailyAt = cleanString(parseRecord(preference?.digest_policy_json ?? "{}").daily_at);
  return /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(dailyAt) ? dailyAt : DEFAULT_DAILY_AT;
}

function reportExists(db: RunnerDatabase, projectID: string, bucket: string): boolean {
  return listPiReportRecords(db, { projectId: projectID, type: REPORT_TYPE }).some((record) => {
    return cleanString(parseRecord(record.body_json).bucket) === bucket;
  });
}

function recoveryCountsInWindow(
  db: RunnerDatabase,
  projectID: string,
  since: string,
  until: string
): { issueRetries: number; sessions: number } {
  const projectClause = projectID ? "and project_id=?" : "";
  const args = projectID ? [since, until, projectID] : [since, until];
  const rows = db.sqlite.query<{ action_type: string; count: number }, string[]>(`
    select action_type, count(*) as count from pi_recovery_attempts
    where status='progress' and updated_at>=? and updated_at<=? ${projectClause}
      and action_type in ('session.resume_followup','session.steer','issue.retry')
    group by action_type
  `).all(...args);
  return {
    issueRetries: rows.filter((row) => row.action_type === "issue.retry").reduce((total, row) => total + row.count, 0),
    sessions: rows.filter((row) => row.action_type !== "issue.retry").reduce((total, row) => total + row.count, 0)
  };
}

function incidentRows(alerts: PiGuardianAlert[], now: Date): Array<Record<string, unknown>> {
  const unique = new Map(alerts.map((alert) => [alert.id, alert]));
  return [...unique.values()].sort((left, right) => right.updated_at.localeCompare(left.updated_at)).slice(0, 10)
    .map((alert) => ({
      alert_id: alert.id,
      alert_type: alert.alert_type,
      project_id: alert.project_id,
      status: alert.status,
      ...guardianAlertPresentation(alert, now)
    }));
}

function scopeMatches(alert: PiGuardianAlert, projectID: string, allProjects: boolean): boolean {
  if (allProjects) return true;
  return projectID === "" ? alert.project_id === "" : alert.project_id === "" || alert.project_id === projectID;
}

function inWindow(value: string, since: string, until: string): boolean {
  const time = Date.parse(value);
  return Number.isFinite(time) && time >= Date.parse(since) && time <= Date.parse(until);
}

function localStamp(date: Date, timezone: string): { date: string; time: string } {
  let parts: Record<string, string>;
  try {
    parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
      day: "2-digit", hour: "2-digit", hourCycle: "h23", minute: "2-digit",
      month: "2-digit", timeZone: timezone || "UTC", year: "numeric"
    }).formatToParts(date).filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
  } catch {
    return localStamp(date, "UTC");
  }
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

function parseRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  try {
    const parsed = JSON.parse(typeof value === "string" ? value : "{}") as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function validTimestamp(value: unknown): string {
  const text = cleanString(value);
  return Number.isFinite(Date.parse(text)) ? text : "";
}
