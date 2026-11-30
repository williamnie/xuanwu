import { mapPiActionEvent, type PiActionEvent } from "./actionsModel.ts";
import { redactAuditJsonText, redactAuditText } from "./auditRedaction.ts";
import { optionalString } from "../../../util/values.ts";

/** Request-local lazy fields: discarded timeline candidates never redact large audit results. */
export function mapActivityAudit(row: Record<string, unknown>): PiActionEvent {
  const reason = optionalString(row.reason), error = optionalString(row.error);
  const payload = optionalString(row.payload_json) || "{}", result = optionalString(row.result_json) || "{}";
  const event = mapPiActionEvent({ ...row, reason: "", error: "", payload_json: "{}", result_json: "{}" });
  for (const [key, read] of [
    ["reason", () => redactAuditText(reason)], ["error", () => redactAuditText(error)],
    ["payload_json", () => redactAuditJsonText(payload)], ["result_json", () => redactAuditJsonText(result)]
  ] as const) {
    let value: string | undefined;
    Object.defineProperty(event, key, { enumerable: true, get: () => value ??= read() });
  }
  return event;
}
