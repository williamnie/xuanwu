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
  sessionManager?: { getEntries(): Array<{ type: string; customType?: string; details?: unknown }> };
  sendCustomMessage(message: { customType: string; content: string; display: boolean; details: Record<string, unknown> }, options?: { triggerTurn?: boolean }): Promise<void>;
};
type ReturnDependencies = { prompt?: typeof runPiConversationPrompt; waitForIdle?: (conversationId: string) => Promise<boolean> };

const returning = new WeakMap<RunnerDatabase, Set<string>>();
const sending = new WeakMap<RunnerDatabase, Map<string, PiAction[]>>();

/** 主人发话和自动续办可能同时到达。临时占用只管这次写入，成功后才在库里标成送达。 */
async function withResults(db: RunnerDatabase, conversationId: string, automatic: boolean, send: (actions: PiAction[]) => Promise<boolean>): Promise<number> {
  const active = sending.get(db) ?? new Map<string, PiAction[]>();
  if (active.has(conversationId)) return 0;
  const actions = unreturnedActions(db, { conversationId }).filter(action => !automatic || CONTINUES.has(actionOutcome(action)));
  if (!actions.length) return 0;
  sending.set(db, active);
  active.set(conversationId, actions);
  try {
    if (!await send(actions)) return 0;
    db.sqlite.transaction(() => { for (const action of actions) claimActionReturn(db, action); })();
    return actions.length;
  } finally { active.delete(conversationId); }
}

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
  if (!await waitForIdle(conversationId)) return;
  const prompt = dependencies.prompt ?? (await import("./piConversationApi.ts")).runPiConversationPrompt;
  await withResults(db, conversationId, true, async actions => {
    for (let attempt = 0; ; attempt += 1) {
      let text: string;
      try {
        const result = await prompt(context, { conversationId, prompt: actionResultsMessage(actions, true), actionResults: true });
        if (result.status === "failed") throw new Error("the model could not continue after the approved action");
        text = result.text.trim();
      } catch (error) {
        if (isPiConversationBusyError(error)) {
          if (attempt < BUSY_RETRIES && await waitForIdle(conversationId)) continue;
          return false;
        }
        console.warn("[action-results] continuing the conversation failed:", redactSensitiveText(errorMessage(error)));
        const names = actions.map(action => action.rationale.split("\n", 1)[0]!.slice(0, 80)).join("；");
        deliver(context, conversationId, actions, bt("b.http.pi.piConversationActionResults.1", { actions: names }), true);
        return false;
      }
      if (text !== "") deliver(context, conversationId, actions, text);
      return true;
    }
  });
}

/** 主人说话的回合开始前：还没送回的结果先补进上下文，不单独触发回合。 */
export async function absorbActionResults(db: RunnerDatabase, conversationId: string, session: ResultSession): Promise<number> {
  return withResults(db, conversationId, false, async actions => {
    await sendActionResults(session, actions, false);
    return true;
  });
}

export function continueActionResults(db: RunnerDatabase, conversationId: string, session: ResultSession): Promise<boolean> {
  const actions = sending.get(db)?.get(conversationId);
  if (!actions) throw new Error("没有等待送回的动作");
  return sendActionResults(session, actions, true);
}

async function sendActionResults(session: ResultSession, actions: PiAction[], triggerTurn: boolean): Promise<boolean> {
  // 会话落盘后、动作记账前可能重启。按稳定编号核对原会话，不能重复唤醒。
  const sent = new Set<string>();
  for (const entry of session.sessionManager?.getEntries() ?? []) {
    if (entry.type !== "custom_message" || entry.customType !== ACTION_RESULT_CUSTOM_TYPE) continue;
    const ids = (entry.details as { action_ids?: unknown } | undefined)?.action_ids;
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === "string") sent.add(id);
  }
  const pending = actions.filter(action => !sent.has(action.id));
  if (!pending.length) return false;
  await session.sendCustomMessage({
    customType: ACTION_RESULT_CUSTOM_TYPE, content: actionResultsMessage(pending, triggerTurn), display: false,
    details: { action_ids: pending.map(action => action.id) }
  }, { triggerTurn });
  return true;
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
function deliver(context: PiConversationContext, conversationId: string, actions: PiAction[], text: string, pending = false): void {
  const db = context.database;
  // 暂时没法续办的提醒只发一次，不能占掉恢复后正式答复的编号。
  const key = `${APP_ACTION_RESULT_KEY_PREFIX}${actions[0]!.id}${pending ? ":pending" : ""}`;
  if (conversationId === MOBILE_CONVERSATION_ID) {
    const sent = deliverAppContactMessage(db, { idempotencyKey: key, text: redactSensitiveText(text), summary: text.split("\n", 1)[0]!.slice(0, 200), sourceKind: "pi_user_notice", conversationID: conversationId });
    if (!sent.duplicate) context.bus?.publish({ type: "app.feed_changed" });
  } else if (/^(feishu|telegram)-/.test(conversationId)) {
    sendContactMessage(db, { kind: "pi_user_notice", text, idempotencyKey: key, conversationID: conversationId });
  }
}
