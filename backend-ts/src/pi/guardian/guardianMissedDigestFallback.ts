import type { RunnerDatabase } from "../../db/database.ts";
import { getPiGuardianAlert, type PiGuardianAlert } from "../../db/repositories/pi.ts";
import type { GuardianAlertDelivery } from "./guardianAlertDelivery.ts";
import {
  notificationPresentation,
  type NotificationPresentation
} from "../../notifications/notificationPresentation.ts";
import { oneLine } from "./guardianAlertText.ts";
import { bt } from "../../i18n/text.ts";

export async function sendMissedDigestPendingFallback(
  db: RunnerDatabase,
  alertIds: string[],
  delivery: GuardianAlertDelivery | undefined
): Promise<void> {
  if (!delivery) return;
  for (const id of unique(alertIds)) {
    const alert = getPiGuardianAlert(db, id);
    if (!isMissedDigestPending(alert)) continue;
    const presentation = notificationPresentation(db);
    await delivery.send(alert, { formatText: (current) => missedDigestText(current, presentation) });
  }
}

function missedDigestText(alert: PiGuardianAlert, presentation: NotificationPresentation): string {
  if (presentation.language === "en-US") {
    return [
      `${presentation.display_name}: A notification digest still needs attention.`,
      `Project: ${field(alert.project_id)}; severity: ${field(alert.severity)}; observed: ${field(alert.watchdog_seen_at)}.`,
      "The digest could not be delivered or has no valid target. Check Guardian and the Supervisor recovery summary."
    ].join("\n");
  }
  return [
    bt("b.pi.guardian.guardianMissedDigestFallback.1", { display_name: presentation.display_name }),
    bt("b.pi.guardian.guardianMissedDigestFallback.2", { field: field(alert.project_id), severityLabel: severityLabel(alert.severity), field2: field(alert.watchdog_seen_at) }),
    bt("b.pi.guardian.guardianMissedDigestFallback.3")
  ].join("\n");
}

function isMissedDigestPending(alert: PiGuardianAlert | null): alert is PiGuardianAlert {
  return alert !== null && alert.alert_type === "missed_digest_pending";
}

function severityLabel(value: string): string {
  return value === "urgent" ? bt("b.pi.guardian.guardianMissedDigestFallback.4") : value === "watch" ? bt("b.pi.guardian.guardianMissedDigestFallback.5") : field(value);
}

function field(value: string): string {
  const text = oneLine(value);
  return text === "" ? "-" : text;
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}
