import type { RunnerDatabase } from "../../db/database.ts";
import { getPiAction, listPiActionEvents, type PiAction } from "../../db/repositories/pi.ts";
import type { EventBus } from "../../events/bus.ts";
import { resolvePiActionDecision } from "../../http/pi/piActionDecision.ts";
import type { ProjectLoopStarter } from "../../http/pi/piActionDispatch.ts";
import type { ExecutorProvider, ExecutorProviderId } from "../../providers/types.ts";
import { recordPiActionAuditEvent } from "../../pi/actions/actionEngine.ts";
import type { FeishuPiActionCardAction } from "./feishuPiActionCards.ts";
import { parsePayload } from "../../util/json.ts";
import { snoozedUntil } from "../im/imPiActionResolve.ts";
import { bt } from "../../i18n/text.ts";
export { resolvePiActionFromIm } from "../im/imPiActionResolve.ts";

type ResolveContext = {
  bus?: EventBus;
  database: RunnerDatabase;
  providers?: Partial<Record<ExecutorProviderId, ExecutorProvider>>;
  startProjectLoop?: ProjectLoopStarter;
};

export async function resolvePiActionFromFeishu(
  context: ResolveContext,
  action: FeishuPiActionCardAction
): Promise<{ ok: true; status: string }> {
  if (action.actionID && callbackAlreadyHandled(context.database, action)) {
    return { ok: true, status: getPiAction(context.database, action.piActionID)?.status ?? "unknown" };
  }
  const actor = feishuActor(action);
  const result = await resolvePiActionDecision(context, {
    actionID: action.piActionID,
    actor,
    comment: action.comment || bt("b.integrations.feishu.feishuPiActionResolve.1"),
    decision: action.decision,
    reason: action.comment || `Feishu ${action.decision}`,
    snoozedUntil: action.decision === "snooze" ? snoozedUntil(action.snoozeMinutes) : undefined
  });
  recordFeishuCallback(context.database, result, action, actor);
  return { ok: true, status: result.status };
}

function callbackAlreadyHandled(db: RunnerDatabase, action: FeishuPiActionCardAction): boolean {
  const callbackID = action.actionID ?? "";
  return listPiActionEvents(db, { actionId: action.piActionID })
    .some((event) => event.event_type === "feishu_callback" &&
      parsePayload(event.payload_json).callback_action_id === callbackID);
}

function recordFeishuCallback(
  db: RunnerDatabase,
  result: PiAction,
  action: FeishuPiActionCardAction,
  actor: string
): void {
  recordPiActionAuditEvent(db, result, "feishu_callback", {
    actor,
    decision: action.decision,
    payload: {
      callback_action_id: action.actionID ?? "",
      chat_id: action.chatID ?? ""
    }
  });
}

function feishuActor(action: FeishuPiActionCardAction): string {
  return `feishu:${action.userID || action.userOpenID || "unknown"}`;
}
