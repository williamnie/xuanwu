/**
 * ADR-XW-0104：对话里提交、等主人批准的动作有了结果，回到同一段对话。
 *
 * - 执行完、执行失败、执行中断、主人要求修改：自动接着跑一个回合，玄武在原来的上下文里往下办，说的话照常进手机信息流。
 *   这个回合没有主人的话，按后台授权跑（再要动手仍出卡片），输出里的文字不会被当成主人的意思。
 * - 主人拒绝、卡片过期：主人自己知道，不打扰；下次说话前补进上下文（absorbActionResults）。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getPiConversation, type PiAction } from "../../db/repositories/pi.ts";
import { bt } from "../../i18n/text.ts";
import { APP_ACTION_RESULT_KEY_PREFIX } from "../../app/appNoticeSessionSync.ts";
import { actionOutcome, actionReturnFacts, claimActionReturn, unreturnedActions } from "../../pi/actions/actionReturns.ts";
import { MOBILE_CONVERSATION_ID } from "../../pi/brain/brainPromptSection.ts";
import { deliverAppContactMessage } from "../../pi/contact/appContactDelivery.ts";
import { sendContactMessage } from "../../pi/contact/contactDelivery.ts";
import { isPiConversationBusyError } from "../../pi/runtime/piConversationBusy.ts";
import { formatUntrustedContent } from "../../security/promptInjectionDefense.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { errorMessage } from "../../util/values.ts";
import type { PiConversationContext, runPiConversationPrompt } from "./piConversationApi.ts";
import { waitForPiConversationIdle } from "./piConversationSteer.ts";

export const ACTION_RESULT_CUSTOM_TYPE = "xuanwu-action-result";
const CONTINUES = new Set(["completed", "failed", "interrupted", "owner_requested_changes"]);
const BUSY_RETRIES = 3;

type ResultSession = {
  sendCustomMessage(message: { customType: string; content: string; display: boolean; details: Record<string, unknown> }, options?: { triggerTurn?: boolean }): Promise<void>;
};
type ReturnDependencies = { prompt?: typeof runPiConversationPrompt; waitForIdle?: (conversationId: string) => Promise<boolean> };

const returning = new WeakMap<RunnerDatabase, Set<string>>();

/** 找出有新结果的对话，各自接着办。同一段对话一次只跑一个。 */
export async function continueChatsWithActionResults(context: PiConversationContext, dependencies: ReturnDependencies = {}): Promise<void> {
  const db = context.database;
  const active = returning.get(db) ?? new Set<string>();
  returning.set(db, active);
  const conversations = new Set(unreturnedActions(db).filter((action) => CONTINUES.has(actionOutcome(action))).map((action) => action.conversation_id));
  await Promise.all([...conversations].filter((id) => !active.has(id) && getPiConversation(db, id) !== null).map(async (id) => {
    active.add(id);
    try { await continueChat(context, id, dependencies); }
    finally { active.delete(id); }
  }));
}

async function continueChat(context: PiConversationContext, conversationId: string, dependencies: ReturnDependencies): Promise<void> {
  const db = context.database;
  const waitForIdle = dependencies.waitForIdle ?? waitForPiConversationIdle;
  // 主人正在说话：等这一回合结束；它开始前如果已经带上了结果，这里就没有要做的了。
  await waitForIdle(conversationId);
  const actions = claimResults(db, conversationId);
  if (!actions.some((action) => CONTINUES.has(actionOutcome(action)))) return;
  const prompt = dependencies.prompt ?? (await import("./piConversationApi.ts")).runPiConversationPrompt;
  let text = "";
  for (let attempt = 0; ; attempt += 1) {
    try {
      const result = await prompt(context, { conversationId, prompt: actionResultsMessage(actions, true), actionResults: true });
      if (result.status === "failed") throw new Error("the model could not continue after the approved action");
      text = result.text.trim();
      break;
    } catch (error) {
      if (attempt < BUSY_RETRIES && isPiConversationBusyError(error) && await waitForIdle(conversationId)) continue;
      console.warn("[action-results] continuing the conversation failed:", redactSensitiveText(errorMessage(error)));
      text = bt("b.http.pi.piConversationActionResults.1", { actions: actions.map((action) => action.rationale.split("\n", 1)[0]!.slice(0, 80)).join("；") });
      break;
    }
  }
  if (text !== "") deliver(context, conversationId, actions, text);
}

/** 主人说话的回合开始前：还没送回的结果先补进上下文，不单独触发回合。 */
export async function absorbActionResults(db: RunnerDatabase, conversationId: string, session: ResultSession): Promise<number> {
  const actions = claimResults(db, conversationId);
  if (actions.length > 0) await sendActionResults(session, actionResultsMessage(actions, false), false);
  return actions.length;
}

export async function sendActionResults(session: ResultSession, content: string, triggerTurn: boolean): Promise<void> {
  await session.sendCustomMessage({ customType: ACTION_RESULT_CUSTOM_TYPE, content, display: false, details: {} }, { triggerTurn });
}

function claimResults(db: RunnerDatabase, conversationId: string): PiAction[] {
  return unreturnedActions(db, { conversationId }).filter((action) => claimActionReturn(db, action));
}

function actionResultsMessage(actions: PiAction[], continueNow: boolean): string {
  return [
    "你之前在这段对话里提交、等主人批准的动作有了下落（这条是系统发的，不是主人说的话）。",
    continueNow
      ? "接着办原来那件事：还有下一步就继续做，做完用一两句话把结果告诉主人；主人要求修改的，照他的意思改了重新提交。再需要批准的，提交后停下即可。"
      : "先知道这个情况，再回答主人接下来的话。",
    ...actions.map((action) => formatUntrustedContent(actionReturnFacts(action), "tool_output"))
  ].join("\n");
}

/** 手机那段对话：写进信息流并按平常的规则推送。网页对话直接显示在会话里。其余（IM）经联系主人的渠道发。 */
function deliver(context: PiConversationContext, conversationId: string, actions: PiAction[], text: string): void {
  const db = context.database;
  const key = `${APP_ACTION_RESULT_KEY_PREFIX}${actions[0]!.id}`;
  if (conversationId === MOBILE_CONVERSATION_ID) {
    deliverAppContactMessage(db, { idempotencyKey: key, text: redactSensitiveText(text), summary: text.split("\n", 1)[0]!.slice(0, 200), sourceKind: "pi_user_notice", conversationID: conversationId });
    context.bus?.publish({ type: "app.feed_changed" });
  } else if (/^(feishu|telegram)-/.test(conversationId)) {
    sendContactMessage(db, { kind: "pi_user_notice", text, idempotencyKey: key, conversationID: conversationId });
  }
}
