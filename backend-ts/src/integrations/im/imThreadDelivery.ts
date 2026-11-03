import type { RunnerDatabase } from "../../db/database.ts";
import { deliverThreadEventToWork } from "../../domain/work/threadFollowups.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { resolveImRepliedIssue } from "./imActionTarget.ts";

export type ImReplyMessage = { author: string; messageId: string; repliedMessageIds: string[]; text: string };

/**
 * Deliver IM replies to Work notifications straight to that Work's thread
 * follow-ups. Senders already passed the channel allowlist, so the reply is
 * authorized feedback, but it never starts a repair on its own: the
 * Supervisor turn that answers the user decides actions. The reply is still
 * guaranteed to reach the Work's next attempt.
 *
 * Returns the newest replied-to issue id, or 0.
 */
export function deliverImRepliesToWork(db: RunnerDatabase, connectorId: string, messages: ImReplyMessage[]): number {
  let latest = 0;
  for (const message of messages) {
    const issueID = resolveImRepliedIssue(db, { connectorId, repliedMessageIds: message.repliedMessageIds });
    if (issueID <= 0 || message.text.trim() === "") continue;
    try {
      deliverThreadEventToWork(db, {
        author: `${connectorId}:${message.author}`,
        authorized: true,
        decisionID: `${connectorId}:reply:${message.messageId}`,
        issueID,
        kind: "im_reply",
        source: connectorId,
        text: message.text,
        threadKey: `${connectorId}:reply:${message.repliedMessageIds.filter(Boolean)[0] ?? ""}`
      }, { allowRepair: false });
      latest = issueID;
    } catch (error) {
      console.warn(JSON.stringify({
        action: "im_thread_delivery",
        error: redactSensitiveText(error instanceof Error ? error.message : String(error)),
        ok: false
      }));
    }
  }
  return latest;
}
