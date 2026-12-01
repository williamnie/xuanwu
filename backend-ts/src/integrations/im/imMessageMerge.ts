import { bt } from "../../i18n/text.ts";
/**
 * How burst IM messages are presented to the Supervisor.
 *
 * People type in bursts: an ask, then a correction, then "also…". Treating
 * every message as an independent request yields several overlapping turns
 * and replies. The coordinator folds a burst into one turn; these helpers
 * phrase it so the agent reads the burst as one evolving request.
 */
export type ImBurstMessage = { messageId: string; text: string };

/** Quiet period production channels wait before starting a lane's first turn. */
export const IM_DEFAULT_MERGE_WINDOW_MS = 1_500;

const MAX_MESSAGE_RUNES = 4_000;

/**
 * A message typed while the agent works on one request often answers a
 * question the agent asked earlier ("which project?"). Without this hint the
 * model folds the answer into the current request and drops the earlier one.
 */
const EARLIER_QUESTION_HINT =
  "It may also answer a question you asked earlier in this conversation (for example which project you meant); " +
  "if so, finish that earlier request with the answer as well, and do not let either request drop.";

export function mergeImBurstPrompt(messages: ImBurstMessage[]): string {
  const items = messages.filter((item) => item.text.trim() !== "");
  if (items.length <= 1) return items[0]?.text.trim() ?? "";
  return [
    `The user sent ${items.length} messages in a row in this conversation (oldest first). ` +
      "Read them as one evolving request: later messages may add to, narrow, correct or cancel earlier ones, " +
      "and the latest intent wins. " + EARLIER_QUESTION_HINT +
      " Act once on the combined request and reply once, making clear how each message was handled.",
    ...items.map((item, index) =>
      `[${index + 1}/${items.length}${index === items.length - 1 ? ", latest" : ""}] message=${item.messageId}\n${clip(item.text)}`)
  ].join("\n\n");
}

/**
 * Lane for a message: its conversation, or a lane of its own for a message
 * that must be handled as itself (a deterministic command), so it is never
 * steered into a live turn, merged into a burst, or queued behind a long turn.
 */
export function imLaneKey(conversationId: string, messageId: string, standalone: boolean): string {
  return standalone ? `${conversationId}:standalone:${messageId}` : conversationId;
}

/** Text injected into a running Supervisor turn for a message that arrived mid-turn. */
export function imSteerText(message: ImBurstMessage): string {
  return [
    `[Follow-up message ${message.messageId} from the same user, sent while you were working on this conversation. ` +
      "It may add to, correct or cancel what you are doing now. " + EARLIER_QUESTION_HINT +
      " Adjust before continuing, and cover it in your single final reply.]",
    clip(message.text)
  ].join("\n");
}

function clip(text: string): string {
  const value = text.trim();
  return value.length > MAX_MESSAGE_RUNES ? `${value.slice(0, MAX_MESSAGE_RUNES)}…` : value;
}

/**
 * Reply for the rare case a conversation stayed busy past the wait budget
 * (a long Web or scheduled turn). This is not a Supervisor outage.
 */
export function imConversationBusyText(presentation: { display_name: string; language: string }): string {
  return presentation.language === "en-US"
    ? `${presentation.display_name} is still finishing an earlier task in this conversation. Your message is saved and will be read with the next turn; send a short nudge if it is urgent.`
    : bt("b.integrations.im.imMessageMerge.1", { display_name: presentation.display_name });
}
