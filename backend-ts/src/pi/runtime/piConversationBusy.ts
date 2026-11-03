/**
 * A PI conversation runs one turn at a time. "Busy" is a normal state of a
 * live conversation, not a Supervisor outage: callers wait, steer or merge,
 * and must not raise Supervisor-unavailable alerts for it.
 */
export const PI_CONVERSATION_BUSY_MESSAGE = "PI conversation is already running";

export function isPiConversationBusyError(error: unknown): boolean {
  return error instanceof Error && error.message === PI_CONVERSATION_BUSY_MESSAGE;
}
