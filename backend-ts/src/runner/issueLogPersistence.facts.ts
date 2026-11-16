import type { ProviderEvent } from "../providers/types.ts";
import { normalizedRunEvent } from "../providers/runEvents.ts";

export function codexFactEvent(event: ProviderEvent): ProviderEvent | undefined {
  const normalized = event.runEvent;
  const method = event.raw?.method ?? normalized?.source.method ?? "";
  const terminal = normalized?.terminal || method === "turn/completed" || event.type === "done";
  const error = normalized?.kind === "error" || event.type === "error" || ["error", "protocol/error"].includes(method);
  if (!terminal && !error && !normalized?.cost &&
      !["approval_requested", "approval_resolved"].includes(normalized?.kind ?? "")) return undefined;
  const runEvent = normalized ?? normalizedRunEvent({
    provider: event.provider, session: event.session, method,
    kind: error ? "error" : "completed", terminal,
    outcome: error ? "failed" : ["interrupted", "cancelled"].includes(event.status ?? "") ? "interrupted"
      : event.status === "failed" ? "failed" : "succeeded"
  });
  return { provider: event.provider, type: event.type, session: event.session,
    status: event.status, error: event.error, text: event.text, command: event.command, path: event.path,
    raw: { method }, runEvent };
}
