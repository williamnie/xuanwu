/**
 * v0.4.0 M3：以主人身份代发「事实类告知」（小北 2026-12-05 定：只放开单聊，每天最多 20 条）。
 *
 * 主 Pi 判断一张草稿是纯事实陈述（已部署、已修好、版本号、上线时间这类）时调 draft_send_fact。
 * 是不是事实由模型判断；下面这些由程序把关，任何一条不过都不发，草稿照旧留给主人点：
 * - 只发挂在 Matter 上、未过期、还没处理的收件箱回复草稿；
 * - 只发单聊，群里一律不发；
 * - 正文不含提问、承诺、道歉、拒绝、评价这类字眼，不含敏感内容，不超过 300 字；
 * - 对方最后一句是在问意见、要主人拍板的，不发；
 * - 作息里的休息时段不发；
 * - 每天（主人时区）最多 20 条。
 * 发出后不推送打扰主人，只在 Matter 里记一条 fact_notice_sent（带原文），主人在事项和对话里能看到并纠正。
 * 主人纠正过的会话（correctFactNotice），以后一律不再自动代发，并写一条强偏好记忆。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getActionProposal, updateActionProposalActions } from "../../db/repositories/pi/actionProposals.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { isInboxProposal } from "../actions/inboxAutonomy.ts";
import { isOnDuty, readUserSchedule } from "../contact/userSchedule.ts";
import { isSensitiveText } from "../inbox/triageApply.ts";
import { cleanString } from "../../util/values.ts";
import { recordFactNoticeCorrection } from "../feedback/behaviorFeedbackMemory.ts";
import { appendMatterEvent, findLink, matterForEntity, resolveMatterId } from "./matterStore.ts";
import { MATTER_REPLY_PROPOSAL_PREFIX } from "./entrustedMatter.ts";

export const FACT_NOTICE_DAILY_LIMIT = 20;
export const FACT_NOTICE_MAX_LENGTH = 300;
export const FACT_NOTICE_SENT_EVENT = "fact_notice_sent";
export const FACT_NOTICE_ACTOR = "xuanwu_fact_notice";
export const FACT_NOTICE_CORRECTED_EVENT = "fact_notice_corrected";

/** 提问、承诺、道歉、拒绝、评价：这些不是事实告知，留给主人。 */
const NOT_FACTUAL = /[?？]|吗|呢|吧|么|抱歉|对不起|不好意思|sorry|保证|承诺|答应|一定会|放心|不行|不能|不可以|拒绝|没法|做不了|我觉得|我认为|建议|感觉|应该|可能|大概|也许|哈哈|谢谢|辛苦/i;
/** 对方在问意见、要主人拍板。 */
const ASKS_DECISION = /要不要|行不行|可不可以|能不能|好不好|怎么看|你觉得|同意吗|批一下|确认一下|拍板|定一下|选哪|哪个好/;

export type FactNoticeHold =
  | "not_found" | "not_inbox_draft" | "handled" | "no_matter" | "stale" | "group_chat" | "empty"
  | "too_long" | "not_factual" | "sensitive" | "asks_decision" | "off_duty" | "daily_limit" | "corrected_chat" | "answers_a_request";

export type FactNoticeCheck =
  | { ok: true; matterId: number; text: string; chatId: number }
  | { ok: false; hold: FactNoticeHold };

/** 只做确定性检查，不发。 */
export function checkFactNotice(db: RunnerDatabase, proposalId: string, now: Date): FactNoticeCheck {
  const hold = (reason: FactNoticeHold): FactNoticeCheck => ({ ok: false, hold: reason });
  const proposal = getActionProposal(db, proposalId);
  if (!proposal) return hold("not_found");
  const action = proposal.actions[0];
  if (!isInboxProposal(proposal) || proposal.actions.length !== 1 || action?.type !== "message.reply_draft") return hold("not_inbox_draft");
  if (proposal.status !== "proposed") return hold("handled");
  // 别人托玄武查的事，回什么由主人看过再发。
  if (proposal.id.startsWith(MATTER_REPLY_PROPOSAL_PREFIX)) return hold("answers_a_request");
  const link = findLink(db, "pi_action_proposal", proposal.id);
  const matterId = matterForEntity(db, "pi_action_proposal", proposal.id);
  if (!link || link.role !== "draft" || matterId === null) return hold("no_matter");
  if (link.stale_at !== "") return hold("stale");
  const chatId = Number(action.payload.inbox_chat_id);
  const chat = getInboxChat(db, chatId);
  if (!chat || chat.chat_type !== "direct") return hold("group_chat");
  if (correctedChat(db, chat.id)) return hold("corrected_chat");
  const text = (cleanString(action.payload.draft) || cleanString(action.payload.content) || cleanString(action.payload.text)).trim();
  if (text === "") return hold("empty");
  if (text.length > FACT_NOTICE_MAX_LENGTH) return hold("too_long");
  if (NOT_FACTUAL.test(text)) return hold("not_factual");
  if (isSensitiveText(text)) return hold("sensitive");
  if (ASKS_DECISION.test(lastIncoming(db, chat.id))) return hold("asks_decision");
  const schedule = readUserSchedule(db);
  if (!isOnDuty(schedule, now)) return hold("off_duty");
  if (sentToday(db, now, schedule.timezone) >= FACT_NOTICE_DAILY_LIMIT) return hold("daily_limit");
  return { ok: true, matterId, text, chatId: chat.id };
}

export type FactNoticeExecute = (db: RunnerDatabase, input: { proposalId: string; matterId: number }) => Promise<{ status: string }>;

/** 检查通过就代发；返回给主 Pi 的结果里写明发了没有、为什么。 */
export async function sendFactNotice(
  db: RunnerDatabase,
  input: { proposalId: string; now: Date; execute?: FactNoticeExecute }
): Promise<{ sent: boolean; hold?: FactNoticeHold; matter_id?: number; status?: string }> {
  const check = checkFactNotice(db, input.proposalId, input.now);
  if (!check.ok) return { sent: false, hold: check.hold };
  const proposal = getActionProposal(db, input.proposalId)!;
  const action = proposal.actions[0]!;
  // 草稿 → 代发，和主人点发送同一条路径（piInboxItemsApi.sendReply），只是批准人换成事实告知检查。
  updateActionProposalActions(db, proposal.id, [{
    ...action, type: "message.reply_send",
    payload: { ...action.payload, draft: check.text, content: check.text, text: check.text, fact_notice: true }
  }]);
  const { status } = await (input.execute ?? defaultExecute)(db, { proposalId: proposal.id, matterId: check.matterId });
  const sent = status === "completed" || status === "executing";
  appendMatterEvent(db, {
    matterId: check.matterId,
    kind: sent ? FACT_NOTICE_SENT_EVENT : "fact_notice_held",
    dedupeKey: `fact_notice:${proposal.id}`,
    payload: { proposal_id: proposal.id, inbox_chat_id: check.chatId, text: check.text, status, actor: FACT_NOTICE_ACTOR },
    now: input.now
  });
  return { sent, matter_id: check.matterId, status };
}

const defaultExecute: FactNoticeExecute = async (db, input) => {
  const { approveAndExecuteActionProposal } = await import("../../http/pi/piActionProposalExecution.ts");
  const result = await approveAndExecuteActionProposal({ database: db }, {
    actor: FACT_NOTICE_ACTOR, proposalID: input.proposalId, factNotice: { matterId: input.matterId }
  });
  return { status: result.executions[0]?.execution_status ?? "" };
};

export class FactNoticeNotFound extends Error {}

/** 主人说这条不该自动发：记事件、写强偏好，这个会话以后不再自动代发。重复纠正幂等。 */
export function correctFactNotice(db: RunnerDatabase, input: { matterId: number; proposalId: string; note?: string; actor: string; now?: Date }) {
  const now = input.now ?? new Date();
  const matterId = resolveMatterId(db, input.matterId);
  const sent = db.sqlite.query<{ payload_json: string }, [number, string, string]>(
    "select payload_json from matter_events where matter_id = ? and kind = ? and json_extract(payload_json, '$.proposal_id') = ? order by id desc limit 1"
  ).get(matterId, FACT_NOTICE_SENT_EVENT, input.proposalId);
  if (!sent) throw new FactNoticeNotFound("no auto-sent notice for this draft in this matter");
  const payload = JSON.parse(sent.payload_json) as { inbox_chat_id?: number; text?: string };
  const chatId = Number(payload.inbox_chat_id) || 0;
  const note = cleanString(input.note).slice(0, 500);
  const { inserted } = appendMatterEvent(db, {
    matterId, kind: FACT_NOTICE_CORRECTED_EVENT, dedupeKey: `fact_notice_corrected:${input.proposalId}`,
    payload: { proposal_id: input.proposalId, inbox_chat_id: chatId, note, actor: input.actor }, now
  });
  const feedback = recordFactNoticeCorrection(db, { proposalId: input.proposalId, chatId, text: cleanString(payload.text), note, actor: input.actor, now });
  return { matter_id: matterId, corrected: inserted, memory_id: feedback?.memory_id ?? "" };
}

function correctedChat(db: RunnerDatabase, chatId: number): boolean {
  return Boolean(db.sqlite.query(
    "select 1 from matter_events where kind = ? and json_extract(payload_json, '$.inbox_chat_id') = ? limit 1"
  ).get(FACT_NOTICE_CORRECTED_EVENT, chatId));
}

function lastIncoming(db: RunnerDatabase, chatId: number): string {
  return db.sqlite.query<{ content: string }, [number]>(
    "select content from external_events where inbox_chat_id = ? and is_self = 0 order by id desc limit 1"
  ).get(chatId)?.content ?? "";
}

/** 主人时区的今天已经代发了几条。 */
function sentToday(db: RunnerDatabase, now: Date, timezone: string): number {
  const today = localDay(now, timezone);
  const rows = db.sqlite.query<{ created_at: string }, [string, string]>(
    "select created_at from matter_events where kind = ? and created_at >= ?"
  ).all(FACT_NOTICE_SENT_EVENT, new Date(now.getTime() - 36 * 3_600_000).toISOString());
  return rows.filter((row) => localDay(new Date(row.created_at), timezone) === today).length;
}

function localDay(at: Date, timezone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timezone || undefined, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}
