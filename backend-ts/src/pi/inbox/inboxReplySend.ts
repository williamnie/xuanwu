/**
 * TD-1 7.3 / TD-5 第 3 节：回复草稿"发送"。
 *
 * 分拣只产生 `message.reply_draft` 提案；用户在待我处理点"发送"（可先改草稿）时，提案动作改为
 * `message.reply_send`，经提案批准路径生成待批 PI 动作并由**用户**批准（TD-3：reply_send 锁定为问，
 * 永远不会自动执行）。动作执行时把回复投进来源插件 outbox（TD-2 6.2，authority = human_approval），
 * 回复目标取会话的 `reply_target`（由引擎写入提案，模型不能指定）。
 * v0.4.0 M3 例外：主 Pi 判为事实类告知、过了 factNotice 确定性检查的，由该路径代主人批准，信封标 deterministic_policy。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import type { PiAction } from "../../db/repositories/pi.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { buildSourcePluginSendEnvelope, enqueueSourcePluginSend } from "../../integrations/sourcePlugins/pluginOutbox.ts";
import { assertDraftFreshForSend } from "../matters/matterDrafts.ts";
import { cleanString, type JsonObject } from "../../util/values.ts";

export const INBOX_REPLY_MAX_LENGTH = 2000;

/** Inbox 来源的回复（payload 由 triageApply 按白名单构造，带 `source_kind = inbox` 与会话 id）。 */
export function isInboxReplyPayload(payload: JsonObject): boolean {
  return cleanString(payload.source_kind) === "inbox" && Number(payload.inbox_chat_id) > 0;
}

/** 已批准的 Inbox `message.reply_send` → 来源插件 outbox。同一 PI 动作重复执行返回已有行，不会重发。 */
export function enqueueInboxReplySend(db: RunnerDatabase, action: PiAction, payload: JsonObject) {
  const proposalId = cleanString(payload.proposal_id);
  if (proposalId) assertDraftFreshForSend(db, "pi_action_proposal", proposalId);
  const chat = getInboxChat(db, Number(payload.inbox_chat_id));
  if (!chat) throw new Error("inbox chat for reply not found");
  const text = replyText(payload);
  if (text === "") throw new Error("reply text is required");
  if (text.length > INBOX_REPLY_MAX_LENGTH) throw new Error(`reply text exceeds ${INBOX_REPLY_MAX_LENGTH} characters`);
  // 回复目标与来源一律取会话（引擎真值），不读 payload 里的 reply_target / source。
  const replyTarget = chat.reply_target && typeof chat.reply_target === "object" ? chat.reply_target as JsonObject : null;
  if (!replyTarget || Object.keys(replyTarget).length === 0) throw new Error("inbox chat has no reply target");
  const envelope = buildSourcePluginSendEnvelope({
    source: chat.source,
    replyTarget: structuredClone(replyTarget),
    text,
    actionId: action.id,
    actionGateRef: `pi_action:${action.id}`,
    idempotencyKey: `inbox-reply:${action.id}`,
    correlationId: cleanString(payload.proposal_id) || action.id,
    factNotice: isFactNoticeAction(db, action.id)
  });
  const { record, created } = enqueueSourcePluginSend(db, envelope, { createdBy: "inbox_reply" });
  return { outbox_id: record.id, outbox_status: record.status, created, source: chat.source, inbox_chat_id: chat.id };
}

function replyText(payload: JsonObject): string {
  return (cleanString(payload.content) || cleanString(payload.text) || cleanString(payload.draft)).trim();
}

/** 只有 factNotice 路径会给 PI 动作记 fact_notice_decision 审计；模型和 payload 都伪造不了。 */
function isFactNoticeAction(db: RunnerDatabase, actionId: string): boolean {
  return Boolean(db.sqlite.query("select 1 from pi_action_events where action_id = ? and event_type = 'fact_notice_decision' limit 1").get(actionId));
}
