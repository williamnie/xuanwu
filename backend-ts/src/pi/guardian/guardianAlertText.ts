import type { PiGuardianAlert } from "../../db/repositories/pi.ts";
import { redactAuditText } from "../../db/repositories/pi/auditRedaction.ts";
import { SUPERVISOR_NOTIFICATION_PREFIX } from "../../xuanwu/userFacingTerminology.ts";
import { guardianAlertPresentation, type GuardianAlertPresentation } from "./guardianAlertPresentation.ts";
import type { NotificationPresentation } from "../../notifications/notificationPresentation.ts";
import { bt } from "../../i18n/text.ts";

export function formatGuardianAlertText(
  alert: PiGuardianAlert,
  now = new Date(),
  presentation: GuardianAlertPresentation = guardianAlertPresentation(alert, now),
  voice?: Pick<NotificationPresentation, "display_name" | "language">
): string {
  const speaker = voice?.display_name || SUPERVISOR_NOTIFICATION_PREFIX();
  if (voice?.language === "en-US") {
    return [
      `${speaker}: ${oneLine(presentation.title)}`,
      `What happened: ${oneLine(presentation.description)}`,
      `Affected area: ${oneLine(presentation.location)}`,
      `What I did: ${oneLine(presentation.pi_action)}`,
      `What you need to do: ${oneLine(presentation.user_action)}`,
      `Current state: ${oneLine(presentation.state_label)}`,
      `Technical reference: ${field(alert.alert_type)} · ${field(alert.id)}`
    ].join("\n");
  }
  return [
    bt("b.pi.guardian.guardianAlertText.1", { speaker, oneLine: oneLine(presentation.title) }),
    bt("b.pi.guardian.guardianAlertText.2", { oneLine: oneLine(presentation.description) }),
    bt("b.pi.guardian.guardianAlertText.3", { oneLine: oneLine(presentation.location) }),
    bt("b.pi.guardian.guardianAlertText.4", { oneLine: oneLine(presentation.pi_action) }),
    bt("b.pi.guardian.guardianAlertText.5", { oneLine: oneLine(presentation.user_action) }),
    bt("b.pi.guardian.guardianAlertText.6", { oneLine: oneLine(presentation.state_label) }),
    bt("b.pi.guardian.guardianAlertText.7", { beijingTime: beijingTime(presentation.first_seen_at) }),
    bt("b.pi.guardian.guardianAlertText.8", { beijingTime: beijingTime(presentation.last_seen_at) }),
    bt("b.pi.guardian.guardianAlertText.9", { field: field(alert.alert_type), field2: field(alert.id) })
  ].join("\n");
}

function field(value: string): string {
  const text = oneLine(value);
  return text === "" ? "-" : text;
}

export function oneLine(value: string): string {
  return redactAuditText(value).replace(/\s+/g, " ").trim();
}

function beijingTime(value: string): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return field(value);
  return bt("b.pi.guardian.guardianAlertText.10", { value: new Date(timestamp + 8 * 60 * 60_000).toISOString().slice(0, 19).replace("T", " ") });
}
