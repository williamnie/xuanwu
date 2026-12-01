import type { PiGuardianAlert } from "../../db/repositories/pi/guardianAlerts.ts";
import { guardianIncidentFirstSeenAt, PROCESS_GROUP_MEMORY_ALERT_TYPE } from "../../observability/processGroupMemory.ts";
import { bt } from "../../i18n/text.ts";

type GuardianAlertHandling = "historical" | "pi_handling" | "user_action_required";

export type GuardianAlertPresentation = {
  active: boolean;
  component: string;
  description: string;
  first_seen_at: string;
  handling: GuardianAlertHandling;
  historical: boolean;
  last_seen_at: string;
  location: string;
  pi_action: string;
  pi_can_handle: boolean;
  requires_user: boolean;
  state_label: string;
  title: string;
  user_action: string;
};

type AlertCopy = {
  component: string;
  description: string;
  piAction: string;
  title: string;
  userAction: string;
  userOwned?: boolean;
};

const AUTO_ESCALATE_AFTER_MS = 30 * 60_000;
const MEMORY_ESCALATE_AFTER_MS = 15 * 60_000;

const ALERT_COPY = (): Record<string, AlertCopy> => ({
  automation_dead_letter: {
    component: bt("b.pi.guardian.guardianAlertPresentation.1"),
    description: bt("b.pi.guardian.guardianAlertPresentation.2"),
    piAction: bt("b.pi.guardian.guardianAlertPresentation.3"),
    title: bt("b.pi.guardian.guardianAlertPresentation.4"),
    userAction: bt("b.pi.guardian.guardianAlertPresentation.5"),
    userOwned: true
  },
  approval_fast_path_error: {
    component: bt("b.pi.guardian.guardianAlertPresentation.6"),
    description: bt("b.pi.guardian.guardianAlertPresentation.7"),
    piAction: bt("b.pi.guardian.guardianAlertPresentation.8"),
    title: bt("b.pi.guardian.guardianAlertPresentation.9"),
    userAction: bt("b.pi.guardian.guardianAlertPresentation.10"),
    userOwned: true
  },
  coordinator_stalled: {
    component: bt("b.pi.guardian.guardianAlertPresentation.11"),
    description: bt("b.pi.guardian.guardianAlertPresentation.12"),
    piAction: bt("b.pi.guardian.guardianAlertPresentation.13"),
    title: bt("b.pi.guardian.guardianAlertPresentation.14"),
    userAction: bt("b.pi.guardian.guardianAlertPresentation.15")
  },
  digest_flush_stalled: {
    component: bt("b.pi.guardian.guardianAlertPresentation.16"),
    description: bt("b.pi.guardian.guardianAlertPresentation.17"),
    piAction: bt("b.pi.guardian.guardianAlertPresentation.18"),
    title: bt("b.pi.guardian.guardianAlertPresentation.19"),
    userAction: bt("b.pi.guardian.guardianAlertPresentation.20")
  },
  guardian_inbox_stalled: {
    component: bt("b.pi.guardian.guardianAlertPresentation.21"),
    description: bt("b.pi.guardian.guardianAlertPresentation.22"),
    piAction: bt("b.pi.guardian.guardianAlertPresentation.23"),
    title: bt("b.pi.guardian.guardianAlertPresentation.24"),
    userAction: bt("b.pi.guardian.guardianAlertPresentation.25")
  },
  handoff_tracker_update_failed: {
    component: bt("b.pi.guardian.guardianAlertPresentation.26"),
    description: bt("b.pi.guardian.guardianAlertPresentation.27"),
    piAction: bt("b.pi.guardian.guardianAlertPresentation.28"),
    title: bt("b.pi.guardian.guardianAlertPresentation.29"),
    userAction: bt("b.pi.guardian.guardianAlertPresentation.30"),
    userOwned: true
  },
  issue_watchdog_runnable_without_runtime: {
    component: bt("b.pi.guardian.guardianAlertPresentation.31"),
    description: bt("b.pi.guardian.guardianAlertPresentation.32"),
    piAction: bt("b.pi.guardian.guardianAlertPresentation.33"),
    title: bt("b.pi.guardian.guardianAlertPresentation.34"),
    userAction: bt("b.pi.guardian.guardianAlertPresentation.35"),
    userOwned: true
  },
  missed_digest_pending: {
    component: bt("b.pi.guardian.guardianAlertPresentation.36"),
    description: bt("b.pi.guardian.guardianAlertPresentation.37"),
    piAction: bt("b.pi.guardian.guardianAlertPresentation.38"),
    title: bt("b.pi.guardian.guardianAlertPresentation.39"),
    userAction: bt("b.pi.guardian.guardianAlertPresentation.40")
  },
  outbox_stalled: {
    component: bt("b.pi.guardian.guardianAlertPresentation.41"),
    description: bt("b.pi.guardian.guardianAlertPresentation.42"),
    piAction: bt("b.pi.guardian.guardianAlertPresentation.43"),
    title: bt("b.pi.guardian.guardianAlertPresentation.44"),
    userAction: bt("b.pi.guardian.guardianAlertPresentation.45")
  },
  pi_runtime_down: {
    component: bt("b.pi.guardian.guardianAlertPresentation.46"),
    description: bt("b.pi.guardian.guardianAlertPresentation.47"),
    piAction: bt("b.pi.guardian.guardianAlertPresentation.48"),
    title: bt("b.pi.guardian.guardianAlertPresentation.49"),
    userAction: bt("b.pi.guardian.guardianAlertPresentation.50"),
    userOwned: true
  },
  [PROCESS_GROUP_MEMORY_ALERT_TYPE]: {
    component: bt("b.pi.guardian.guardianAlertPresentation.51"),
    description: bt("b.pi.guardian.guardianAlertPresentation.52"),
    piAction: bt("b.pi.guardian.guardianAlertPresentation.53"),
    title: bt("b.pi.guardian.guardianAlertPresentation.54"),
    userAction: bt("b.pi.guardian.guardianAlertPresentation.55")
  },
  scheduler_stalled: {
    component: bt("b.pi.guardian.guardianAlertPresentation.56"),
    description: bt("b.pi.guardian.guardianAlertPresentation.57"),
    piAction: bt("b.pi.guardian.guardianAlertPresentation.58"),
    title: bt("b.pi.guardian.guardianAlertPresentation.59"),
    userAction: bt("b.pi.guardian.guardianAlertPresentation.60")
  }
});

export function guardianAlertPresentation(
  alert: PiGuardianAlert,
  now: Date = new Date()
): GuardianAlertPresentation {
  const copy = ALERT_COPY()[alert.alert_type] ?? fallbackCopy(alert.alert_type);
  const historical = alert.status === "resolved" || alert.status === "suppressed";
  const active = !historical;
  const firstSeenAt = guardianIncidentFirstSeenAt(alert);
  const requiresUser = active && requiresUserAction(alert, copy, now.getTime() - Date.parse(firstSeenAt));
  const handling: GuardianAlertHandling = historical
    ? "historical"
    : requiresUser
      ? "user_action_required"
      : "pi_handling";
  return {
    active,
    component: copy.component,
    description: copy.description,
    first_seen_at: firstSeenAt,
    handling,
    historical,
    last_seen_at: alert.watchdog_seen_at || alert.updated_at,
    location: alertLocation(alert),
    pi_action: copy.piAction,
    pi_can_handle: active && !requiresUser && !copy.userOwned,
    requires_user: requiresUser,
    state_label: stateLabel(alert, handling),
    title: copy.title,
    user_action: requiresUser ? copy.userAction : bt("b.pi.guardian.guardianAlertPresentation.61")
  };
}

function requiresUserAction(alert: PiGuardianAlert, copy: AlertCopy, age: number): boolean {
  if (alert.status === "acked") return false;
  if (alert.alert_type === PROCESS_GROUP_MEMORY_ALERT_TYPE) return age >= MEMORY_ESCALATE_AFTER_MS;
  if (copy.userOwned) return true;
  if (alert.max_retry_count > 0 && alert.retry_count >= alert.max_retry_count) return true;
  return age >= AUTO_ESCALATE_AFTER_MS && !alwaysPiOwned(alert.alert_type);
}

function alwaysPiOwned(alertType: string): boolean {
  return alertType === "missed_digest_pending";
}

function alertLocation(alert: PiGuardianAlert): string {
  const values = [
    alert.project_id ? bt("b.pi.guardian.guardianAlertPresentation.62", { project_id: alert.project_id }) : bt("b.pi.guardian.guardianAlertPresentation.63"),
    alert.issue_id > 0 ? `Issue #${alert.issue_id}` : "",
    alert.run_group_id ? bt("b.pi.guardian.guardianAlertPresentation.64", { run_group_id: alert.run_group_id }) : ""
  ].filter(Boolean);
  return values.join(" · ");
}

function stateLabel(alert: PiGuardianAlert, handling: GuardianAlertHandling): string {
  if (handling === "historical") return alert.status === "suppressed" ? bt("b.pi.guardian.guardianAlertPresentation.65") : bt("b.pi.guardian.guardianAlertPresentation.66");
  if (alert.status === "acked") return bt("b.pi.guardian.guardianAlertPresentation.67");
  if (alert.alert_type === PROCESS_GROUP_MEMORY_ALERT_TYPE) {
    return handling === "user_action_required" ? bt("b.pi.guardian.guardianAlertPresentation.68") : bt("b.pi.guardian.guardianAlertPresentation.69");
  }
  if (handling === "user_action_required") return bt("b.pi.guardian.guardianAlertPresentation.70");
  return bt("b.pi.guardian.guardianAlertPresentation.71");
}

function fallbackCopy(alertType: string): AlertCopy {
  const connection = /connect|provider|auth|unavailable/i.test(alertType);
  return {
    component: connection ? bt("b.pi.guardian.guardianAlertPresentation.72") : "Guardian Runtime",
    description: connection
      ? bt("b.pi.guardian.guardianAlertPresentation.73")
      : bt("b.pi.guardian.guardianAlertPresentation.74"),
    piAction: bt("b.pi.guardian.guardianAlertPresentation.75"),
    title: connection ? bt("b.pi.guardian.guardianAlertPresentation.76") : bt("b.pi.guardian.guardianAlertPresentation.77"),
    userAction: bt("b.pi.guardian.guardianAlertPresentation.78"),
    userOwned: connection
  };
}
