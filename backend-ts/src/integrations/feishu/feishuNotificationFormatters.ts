import type { Issue } from "../../db/repositories/issues.ts";
import { redactedUserVisibleText } from "../../util/redact.ts";
import { SUPERVISOR_NOTIFICATION_PREFIX } from "../../xuanwu/userFacingTerminology.ts";
import { cleanString } from "../../util/values.ts";
import { bt } from "../../i18n/text.ts";

const SUMMARY_LIMIT = 180;

export function formatIssueStatusNotification(issue: Issue): string {
  const title = safeSummary(issue.title || bt("b.integrations.feishu.feishuNotificationFormatters.1"), 80);
  if (issue.status === "todo") return startText(issue.id, title, bt("b.integrations.feishu.feishuNotificationFormatters.2"));
  if (issue.status === "in_progress") return startText(issue.id, title, bt("b.integrations.feishu.feishuNotificationFormatters.3"));
  if (issue.status === "done") return doneText(issue, title);
  if (issue.status === "needs_user") return needsUserText(issue, title);
  return failedText(issue, title);
}

export function formatApprovalNotification(issue: Issue, command: string, path: string): string {
  const detail = [command ? bt("b.integrations.feishu.feishuNotificationFormatters.4", { safeSummary: safeSummary(command, SUMMARY_LIMIT) }) : "",
    path ? bt("b.integrations.feishu.feishuNotificationFormatters.5", { safeSummary: safeSummary(path, SUMMARY_LIMIT) }) : ""].filter(Boolean).join(bt("b.integrations.feishu.feishuNotificationFormatters.6"));
  return [
    bt("b.integrations.feishu.feishuNotificationFormatters.7", { SUPERVISOR_NOTIFICATION_PREFIX: SUPERVISOR_NOTIFICATION_PREFIX(), id: issue.id, safeSummary: safeSummary(issue.title || bt("b.integrations.feishu.feishuNotificationFormatters.1"), 80) }),
    detail || bt("b.integrations.feishu.feishuNotificationFormatters.8"),
    bt("b.integrations.feishu.feishuNotificationFormatters.9"),
    bt("b.integrations.feishu.feishuNotificationFormatters.10")
  ].join("\n");
}

export function formatPiActionPendingNotification(input: {
  actionDetail?: string;
  actionID: string;
  actionType: string;
  issueID?: number;
}): string {
  const issue = input.issueID ? `issue #${input.issueID}` : bt("b.integrations.feishu.feishuNotificationFormatters.11");
  const actionID = safeSummary(input.actionID, 80);
  const actionType = safeSummary(input.actionType || "Supervisor action", 80);
  return [
    bt("b.integrations.feishu.feishuNotificationFormatters.12", { SUPERVISOR_NOTIFICATION_PREFIX: SUPERVISOR_NOTIFICATION_PREFIX(), issue }),
    bt("b.integrations.feishu.feishuNotificationFormatters.13", { actionType, actionID }),
    input.actionDetail ? bt("b.integrations.feishu.feishuNotificationFormatters.14", { safeSummary: safeSummary(input.actionDetail, 360) }) : "",
    bt("b.integrations.feishu.feishuNotificationFormatters.15")
  ].filter(Boolean).join("\n");
}

export function formatPiNeedsUserNotification(input: {
  diagnosis: string;
  issueID?: number;
  message: string;
  nextStep: string;
  provider: string;
  userFacingMessage?: string;
}): string {
  const composed = safeMultiline(input.userFacingMessage, 900);
  if (composed !== "") return composed;
  const issue = input.issueID ? `issue #${input.issueID}` : bt("b.integrations.feishu.feishuNotificationFormatters.11");
  const provider = safeSummary(input.provider || "unknown", 80);
  const diagnosis = safeSummary(input.diagnosis || "needs_user", 100);
  const message = safeSummary(input.message || bt("b.integrations.feishu.feishuNotificationFormatters.16"), SUMMARY_LIMIT);
  const nextStep = safeSummary(input.nextStep || bt("b.integrations.feishu.feishuNotificationFormatters.17"), SUMMARY_LIMIT);
  return [
    bt("b.integrations.feishu.feishuNotificationFormatters.18", { SUPERVISOR_NOTIFICATION_PREFIX: SUPERVISOR_NOTIFICATION_PREFIX(), issue }),
    bt("b.integrations.feishu.feishuNotificationFormatters.19", { message, diagnosis, provider }),
    bt("b.integrations.feishu.feishuNotificationFormatters.20", { nextStep })
  ].join("\n");
}

function startText(issueID: number, title: string, status: string): string {
  return [
    bt("b.integrations.feishu.feishuNotificationFormatters.21", { SUPERVISOR_NOTIFICATION_PREFIX: SUPERVISOR_NOTIFICATION_PREFIX(), issueID, title, status }),
    bt("b.integrations.feishu.feishuNotificationFormatters.22")
  ].join("\n");
}

function doneText(issue: Issue, title: string): string {
  return [
    bt("b.integrations.feishu.feishuNotificationFormatters.23", { SUPERVISOR_NOTIFICATION_PREFIX: SUPERVISOR_NOTIFICATION_PREFIX(), id: issue.id, title }),
    issue.error
      ? bt("b.integrations.feishu.feishuNotificationFormatters.24", { safeSummary: safeSummary(issue.error, SUMMARY_LIMIT) })
      : bt("b.integrations.feishu.feishuNotificationFormatters.25")
  ].join("\n");
}

function needsUserText(issue: Issue, title: string): string {
  return [
    bt("b.integrations.feishu.feishuNotificationFormatters.26", { SUPERVISOR_NOTIFICATION_PREFIX: SUPERVISOR_NOTIFICATION_PREFIX(), id: issue.id, title }),
    issue.error ? bt("b.integrations.feishu.feishuNotificationFormatters.27", { safeSummary: safeSummary(issue.error, SUMMARY_LIMIT) }) : bt("b.integrations.feishu.feishuNotificationFormatters.28")
  ].join("\n");
}

function failedText(issue: Issue, title: string): string {
  const error = safeSummary(issue.error || bt("b.integrations.feishu.feishuNotificationFormatters.29"), SUMMARY_LIMIT);
  return [
    bt("b.integrations.feishu.feishuNotificationFormatters.30", { SUPERVISOR_NOTIFICATION_PREFIX: SUPERVISOR_NOTIFICATION_PREFIX(), id: issue.id, title }),
    bt("b.integrations.feishu.feishuNotificationFormatters.31", { error }),
    bt("b.integrations.feishu.feishuNotificationFormatters.32", { id: issue.id })
  ].join("\n");
}

function safeSummary(value: unknown, maxRunes: number): string {
  const safe = redactedUserVisibleText(cleanString(value));
  const runes = [...safe];
  return runes.length <= maxRunes ? safe : `${runes.slice(0, maxRunes - 1).join("")}…`;
}

function safeMultiline(value: unknown, maxRunes: number): string {
  const lines = cleanString(value).split(/\r?\n/)
    .map((line) => redactedUserVisibleText(line))
    .filter(Boolean);
  const safe = lines.join("\n");
  const runes = [...safe];
  return runes.length <= maxRunes ? safe : `${runes.slice(0, maxRunes - 1).join("")}…`;
}
