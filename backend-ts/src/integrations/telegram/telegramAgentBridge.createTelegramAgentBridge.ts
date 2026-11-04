import { createImConversationCoordinator } from "../im/imConversationCoordinator.ts";
import { imLaneKey, imSteerText } from "../im/imMessageMerge.ts";
import { parseContactCommand } from "../../pi/contact/contactCommand.ts";
import { isContactBindingCommand } from "../../pi/contact/contactBinding.ts";
import { type ImConversationRoute } from "../im/imConversationRouting.ts";
import { type ImProjectContextResult } from "../im/imProjectContext.ts";
import type { Options, BridgeInput, RunResult } from "./telegramAgentBridge.model.ts";
import { acknowledge, linked, REPLY_TYPE, prepare, recordMergedReplies, sendSelection, sendReply } from "./telegramAgentBridge.sendSelection.ts";
import { runConversation, sendStandaloneText, resolveProjectSelection } from "./telegramAgentBridge.runConversation.ts";

export function createTelegramAgentBridge(options: Options) {
  const coordinator = createImConversationCoordinator<BridgeInput, {
    projectContext: ImProjectContextResult;
    route: ImConversationRoute;
  }, RunResult>({
    acknowledge: (input) => isContactBindingCommand(input.normalized.message.text)
      ? Promise.resolve()
      : acknowledge(options, input),
    alreadyHandled: (input) => linked(options.database, input, REPLY_TYPE, "agent_reply"),
    dedupeKey: (input) => input.normalized.envelope.audit.idempotency_key,
    // A contact command ("批准 12") must run as itself, never be steered into or merged with a Supervisor turn.
    laneKey: (input, prepared) => imLaneKey(prepared.route.conversationId, input.normalized.message.message_id,
      Boolean(options.contactCommand) && (parseContactCommand(input.normalized.message.text) !== null || isContactBindingCommand(input.normalized.message.text))),
    mergeWindowMs: options.mergeWindowMs,
    policy: (input) => input.normalized.attention.decision === "ignore" ? "ignored_by_attention" : "",
    prepare: (input) => prepare(options, input),
    reply: async (input, run, merged) => {
      const result = run.kind === "selection"
        ? await sendSelection(options, input, run)
        : await sendReply(options, input, run.text, run);
      if (result.replied) recordMergedReplies(options.database, merged, run);
      return result;
    },
    run: (input, prepared, merged) => runConversation(options, input, prepared.route, prepared.projectContext, merged),
    steer: async (input, prepared) => {
      if (!options.steerSupervisorConversation || prepared.route.isNewCommand) return false;
      if (prepared.projectContext.status === "ambiguous") return false;
      const text = prepared.route.prompt || input.normalized.prompt;
      if (text.trim() === "") return false;
      return options.steerSupervisorConversation(prepared.route.conversationId, imSteerText({
        messageId: input.normalized.message.message_id,
        text
      }));
    },
    text: (run) => run.text
  });
  return {
    handle: (input: BridgeInput) => coordinator.handle(input),
    presentInteractionResult: (input: { callbackId: string; chatId: string; text: string; threadId: string }) =>
      sendStandaloneText(options, input.chatId, input.text, `${input.callbackId}:result`, input.threadId),
    resolveProjectSelection: (input: {
      callbackId: string; chatId: string; messageId: string; projectId: string; selectionId: string; threadId: string; userId: string;
    }) => resolveProjectSelection(options, input)
  };
}
