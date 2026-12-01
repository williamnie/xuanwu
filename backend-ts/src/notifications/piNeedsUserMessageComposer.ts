import type { AgentSession } from "../db/repositories/agentSessions.ts";
import type { Issue, IssueRun } from "../db/repositories/issues.ts";
import { redactedUserVisibleText } from "../util/redact.ts";
import { bt } from "../i18n/text.ts";

type PiNeedsUserMessageInput = {
  diagnosis: string;
  issue: Issue;
  message: string;
  nextStep: string;
  provider: string;
  run?: IssueRun;
  session?: AgentSession | null;
};

const SUMMARY_LIMIT = 180;
const TITLE_LIMIT = 80;

export function composePiNeedsUserMessage(input: PiNeedsUserMessageInput): string {
  const issueTitle = summary(input.issue.title || bt("b.notifications.piNeedsUserMessageComposer.1"), TITLE_LIMIT);
  return [
    bt("b.notifications.piNeedsUserMessageComposer.2", { id: input.issue.id, issueTitle }),
    bt("b.notifications.piNeedsUserMessageComposer.3", { blockerSummary: blockerSummary(input) }),
    bt("b.notifications.piNeedsUserMessageComposer.4", { runtimeStatus: runtimeStatus(input) }),
    bt("b.notifications.piNeedsUserMessageComposer.5", { retryRationale: retryRationale(input.diagnosis) }),
    bt("b.notifications.piNeedsUserMessageComposer.6", { nextStep: nextStep(input) })
  ].join("\n");
}

function runtimeStatus(input: PiNeedsUserMessageInput): string {
  return [
    `issue=${summary(input.issue.status || "unknown", 40)}`,
    runStatus(input.run),
    sessionStatus(input.session),
    input.provider ? `provider=${summary(input.provider, 40)}` : ""
  ].filter(Boolean).join(bt("b.notifications.piNeedsUserMessageComposer.7"));
}

function runStatus(run: IssueRun | undefined): string {
  if (!run) return bt("b.notifications.piNeedsUserMessageComposer.8");
  const ended = run.ended_at === "" ? bt("b.notifications.piNeedsUserMessageComposer.9") : bt("b.notifications.piNeedsUserMessageComposer.10");
  return bt("b.notifications.piNeedsUserMessageComposer.11", { summary: summary(run.status || "unknown", 40), ended });
}

function sessionStatus(session: AgentSession | null | undefined): string {
  if (!session) return bt("b.notifications.piNeedsUserMessageComposer.12");
  const status = summary(session.status || "unknown", 40);
  const updated = summary(session.updated_at || "unknown", 40);
  return bt("b.notifications.piNeedsUserMessageComposer.13", { status, updated });
}

function blockerSummary(input: PiNeedsUserMessageInput): string {
  const friendly = friendlyDiagnosis(input.diagnosis);
  const detail = summary(input.message, SUMMARY_LIMIT);
  return detail === "" ? bt("b.notifications.piNeedsUserMessageComposer.14", { friendly }) : bt("b.notifications.piNeedsUserMessageComposer.15", { friendly, detail });
}

function nextStep(input: PiNeedsUserMessageInput): string {
  const explicit = summary(input.nextStep, SUMMARY_LIMIT);
  if (explicit !== "") return explicit;
  if (isAuthDiagnosis(input.diagnosis)) return bt("b.notifications.piNeedsUserMessageComposer.16");
  if (hasDiagnosis(input.diagnosis, ["provider_not_registered"])) return bt("b.notifications.piNeedsUserMessageComposer.17");
  if (hasDiagnosis(input.diagnosis, ["todo_without_session"])) return bt("b.notifications.piNeedsUserMessageComposer.18");
  return bt("b.notifications.piNeedsUserMessageComposer.19");
}

function retryRationale(diagnosis: string): string {
  if (isAuthDiagnosis(diagnosis)) return bt("b.notifications.piNeedsUserMessageComposer.20");
  if (hasDiagnosis(diagnosis, ["provider_not_registered"])) return bt("b.notifications.piNeedsUserMessageComposer.21");
  if (hasDiagnosis(diagnosis, ["business_failure", "test_failure", "requires_human_decision"])) {
    return bt("b.notifications.piNeedsUserMessageComposer.22");
  }
  return bt("b.notifications.piNeedsUserMessageComposer.23");
}

function friendlyDiagnosis(value: string): string {
  if (isAuthDiagnosis(value)) return bt("b.notifications.piNeedsUserMessageComposer.24");
  if (hasDiagnosis(value, ["provider_runtime_unavailable", "runtime_unavailable"])) return bt("b.notifications.piNeedsUserMessageComposer.25");
  if (hasDiagnosis(value, ["provider_not_registered"])) return bt("b.notifications.piNeedsUserMessageComposer.26");
  if (hasDiagnosis(value, ["todo_without_session"])) return bt("b.notifications.piNeedsUserMessageComposer.27");
  if (hasDiagnosis(value, ["business_failure", "test_failure"])) return bt("b.notifications.piNeedsUserMessageComposer.28");
  if (hasDiagnosis(value, ["requires_human_decision", "needs_user"])) return bt("b.notifications.piNeedsUserMessageComposer.29");
  return summary(value, 80) || bt("b.notifications.piNeedsUserMessageComposer.29");
}

function isAuthDiagnosis(value: string): boolean {
  return hasDiagnosis(value, ["auth", "unauthorized", "permission", "credential", "provider_auth_failed"]);
}

function hasDiagnosis(value: string, needles: string[]): boolean {
  const text = value.toLowerCase();
  return needles.some((needle) => text.includes(needle));
}

function summary(value: unknown, limit: number): string {
  const safe = redactedUserVisibleText(typeof value === "string" ? value : "");
  const runes = [...safe];
  return runes.length <= limit ? safe : `${runes.slice(0, limit - 1).join("")}…`;
}
