import type { AppEvent, EventBus } from "../events/bus.ts";
import type { RunnerDatabase } from "../db/database.ts";
import { createNotification } from "../db/repositories/notifications.ts";
import type { ProjectFinding } from "../pi/reports/projectFindings.ts";
import { SUPERVISOR_NOTIFICATION_PREFIX } from "../xuanwu/userFacingTerminology.ts";
import { redactedUserVisibleText } from "../util/redact.ts";
import { parsePayload } from "../util/json.ts";
import { bt } from "../i18n/text.ts";

type PiNeedsUserNotificationPayload = {
  action_id?: string;
  composer?: string;
  diagnosis?: string;
  event: "pi.needs_user";
  issue_id: number;
  message: string;
  next_step?: string;
  occurred_at: string;
  project_id: string;
  project_name: string;
  provider?: string;
  reason: string;
  status: string;
  title: string;
  user_facing_message?: string;
};

type PublishPiNeedsUserNotificationInput = {
  actionID?: string;
  bus?: Pick<EventBus, "publish">;
  database: RunnerDatabase;
  diagnosis?: string;
  issue: { id: number; project_id: string; status: string; title: string };
  message?: string;
  nextStep?: string;
  now?: Date;
  project: { id: string; name: string };
  provider?: string;
  userFacingMessage?: string;
};

type PublishNeedsUserFindingNotificationsInput = {
  bus?: EventBus;
  database?: RunnerDatabase;
  findings: ProjectFinding[];
  notifyOnNeedsUser: boolean;
  now?: Date;
  project: { id: string; name: string };
};

const NEEDS_USER_EVENT = "pi.needs_user";

export function publishPiNeedsUserNotification(
  input: PublishPiNeedsUserNotificationInput
): PiNeedsUserNotificationPayload | null {
  const actionID = redactNotificationText(input.actionID ?? "");
  if (actionID !== "" && existingNeedsUserActionNotification(input.database, input.issue.id, actionID)) return null;
  const now = input.now ?? new Date();
  const payload = actionNotificationPayload(input, actionID, now.toISOString());
  if (!recordNotification(input.database, payload, now, 0)) return null;
  input.bus?.publish(notificationEvent(payload));
  return payload;
}

export function publishNeedsUserFindingNotifications(
  input: PublishNeedsUserFindingNotificationsInput
): PiNeedsUserNotificationPayload[] {
  if (!input.notifyOnNeedsUser) return [];
  const now = input.now ?? new Date();
  const payloads: PiNeedsUserNotificationPayload[] = [];
  for (const finding of input.findings.filter(isNeedsUserFinding)) {
    const payload = notificationPayload(input.project, finding, now.toISOString());
    if (!recordNotification(input.database, payload, now)) continue;
    payloads.push(payload);
    input.bus?.publish(notificationEvent(payload));
  }
  return payloads;
}

function actionNotificationPayload(
  input: PublishPiNeedsUserNotificationInput,
  actionID: string,
  occurredAt: string
): PiNeedsUserNotificationPayload {
  const diagnosis = redactNotificationText(input.diagnosis ?? "") || "needs_user";
  const nextStep = redactNotificationText(input.nextStep ?? "") || bt("b.notifications.piNotifier.1");
  const provider = redactNotificationText(input.provider) || "unknown";
  const userFacingMessage = redactNotificationMultiline(input.userFacingMessage);
  const message = userFacingMessage || actionMessage(input.issue.id, provider, diagnosis, input.message, nextStep);
  return compactPayload({
    action_id: actionID || undefined,
    composer: userFacingMessage ? "pi_needs_user_v1" : undefined,
    diagnosis,
    event: NEEDS_USER_EVENT,
    issue_id: input.issue.id,
    message,
    next_step: nextStep,
    occurred_at: occurredAt,
    project_id: redactNotificationText(input.issue.project_id || input.project.id),
    project_name: redactNotificationText(input.project.name),
    provider,
    reason: diagnosis,
    status: redactNotificationText(input.issue.status),
    title: redactNotificationText(input.issue.title),
    user_facing_message: userFacingMessage || undefined
  });
}

function actionMessage(
  issueID: number,
  provider: string,
  diagnosis: string,
  message: unknown,
  nextStep: string
): string {
  return [
    bt("b.notifications.piNotifier.2", { SUPERVISOR_NOTIFICATION_PREFIX: SUPERVISOR_NOTIFICATION_PREFIX(), issueID }),
    bt("b.notifications.piNotifier.5", { redactNotificationText: redactNotificationText(message ?? bt("b.notifications.piNotifier.3")), diagnosis, value: provider ? bt("b.notifications.piNotifier.4", { provider }) : "" }),
    bt("b.notifications.piNotifier.6", { nextStep })
  ].filter(Boolean).join("\n");
}

function isNeedsUserFinding(finding: ProjectFinding): boolean {
  return finding.notification?.type === NEEDS_USER_EVENT || finding.category === "needs_user";
}

function notificationPayload(
  project: PublishNeedsUserFindingNotificationsInput["project"],
  finding: ProjectFinding,
  occurredAt: string
): PiNeedsUserNotificationPayload {
  return {
    event: NEEDS_USER_EVENT,
    issue_id: finding.issue_id,
    message: redactNotificationText(finding.notification?.message || finding.message),
    occurred_at: occurredAt,
    project_id: redactNotificationText(project.id),
    project_name: redactNotificationText(project.name),
    reason: redactNotificationText(finding.reason),
    status: redactNotificationText(finding.status),
    title: redactNotificationText(finding.title)
  };
}

function notificationEvent(payload: PiNeedsUserNotificationPayload): AppEvent {
  return {
    type: NEEDS_USER_EVENT,
    issueId: payload.issue_id,
    projectId: payload.project_id,
    status: payload.status,
    text: payload.message,
    payload: JSON.stringify(payload),
    created_at: payload.occurred_at
  };
}

function recordNotification(
  database: RunnerDatabase | undefined,
  payload: PiNeedsUserNotificationPayload,
  now: Date,
  cooldownMs?: number
): boolean {
  if (!database) return true;
  return createNotification(database, {
    event: payload.event,
    issueID: payload.issue_id,
    message: payload.message,
    payload: JSON.stringify(payload),
    projectID: payload.project_id,
    title: payload.title
  }, now, cooldownMs) !== null;
}

function redactNotificationText(value: unknown): string {
  return redactedUserVisibleText(typeof value === "string" ? value : "");
}

function redactNotificationMultiline(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.split(/\r?\n/)
    .map((line) => redactedUserVisibleText(line))
    .filter(Boolean)
    .join("\n")
    .trim();
}

function existingNeedsUserActionNotification(db: RunnerDatabase, issueID: number, actionID: string): boolean {
  return db.sqlite.query<{ payload: string }, [number]>(
    "select payload from notifications where event='pi.needs_user' and issue_id=?"
  ).all(issueID).some((row) => parsePayload(row.payload).action_id === actionID);
}

function compactPayload(input: PiNeedsUserNotificationPayload): PiNeedsUserNotificationPayload {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as PiNeedsUserNotificationPayload;
}
