import { activePiRuns } from "./piConversationView.ts";

/**
 * Live-turn steering for channel conversations.
 *
 * A steered message joins the running PI turn: the agent sees it before its
 * next model call (or, if the turn is already wrapping up, in one extra
 * prompt of the same turn), so a single reply covers it. `steered` is only
 * returned when the turn is still guaranteed to deliver the message.
 */
export type PiConversationSteerResult = "steered" | "not_running";

const MAX_STEER_RUNES = 8_000;

export async function steerActivePiConversation(conversationID: string, text: string): Promise<PiConversationSteerResult> {
  const active = activePiRuns.get(conversationID);
  const body = text.trim();
  if (!active || !active.acceptingSteer || body === "") return "not_running";
  const pending = active.session.steer(body.slice(0, MAX_STEER_RUNES), undefined, { source: "rpc" });
  active.steers.add(pending);
  try {
    const outcome = await pending;
    // A turn that failed or closed without absorbing this steer cannot deliver it.
    return outcome === "queued" && active.acceptingSteer ? "steered" : "not_running";
  } catch {
    return "not_running";
  } finally {
    active.steers.delete(pending);
  }
}

/** Upper bound on extra prompts a turn spends absorbing late steers before it closes. */
export const MAX_LATE_STEER_ROUNDS = 3;

/**
 * Wait until no turn is active on the conversation. Used when a turn started
 * elsewhere (Web, scheduled continuation) holds the conversation: channel
 * messages wait for it instead of failing as "Supervisor unavailable".
 */
export async function waitForPiConversationIdle(
  conversationID: string,
  options: { pollMs?: number; timeoutMs?: number } = {}
): Promise<boolean> {
  const pollMs = options.pollMs ?? 500;
  const deadline = Date.now() + (options.timeoutMs ?? 15 * 60_000);
  while (activePiRuns.has(conversationID)) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return true;
}
