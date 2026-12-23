/**
 * 主人在聊天里回了话，看他是不是答应了要自己去做一件事；是就出一张「要不要记成待办」的卡（ADR-XW-0104 §7）。
 * 每条回复只看一次，看过的记在审计里；判断失败也算看过，不反复花钱。发出去满一分钟再看，紧接着说「好了」的就不用问。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { listInboxChatMessages, type InboxMessageRow } from "../../db/repositories/inbox/inboxEvents.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { cleanString, errorMessage } from "../../util/values.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { proposalChat } from "../actions/inboxAutonomy.ts";
import { brainModelConfigured, createBrainModel } from "../brain/brainModel.ts";
import { readUserTimeZone } from "../contact/userSchedule.ts";
import { createTodoOffer, openTodoOffers } from "../inbox/todoOffer.ts";
import { listTodos } from "../inbox/todos.ts";
import { localDateTime } from "../inbox/triageContext.ts";
import type { TriageModel } from "../inbox/triageRunner.ts";
import { OWNER_PROMISE_SYSTEM, ownerPromiseInput, parseOwnerPromise } from "./matterQuestionPrompts.ts";
import { resolveMatterId } from "./matterStore.ts";

export const OWNER_PROMISE_CHECKED_EVENT = "matter.owner_promise_checked";
const TIMEOUT_MS = 60_000;
const SETTLE_MS = 60_000;
/** 更早的不补看：停机很久再起来时，旧话重提只会烦人。 */
const LOOKBACK_MS = 12 * 3_600_000;
const CHAT_LINES = 8;
const PER_RUN = 5;

type Reply = { id: number; matter_id: number; payload_json: string; created_at: string };
type OwnerReply = { matterId: number; chatId: number; source: string; said: InboxMessageRow; chat: InboxMessageRow[]; key: string };

const running = new WeakSet<RunnerDatabase>();

/** 返回出了几张卡。上一次还没跑完时直接返回。 */
export async function offerOwnerTodos(db: RunnerDatabase, options: { now?: Date; model?: TriageModel } = {}): Promise<number> {
  if (running.has(db) || (!options.model && !brainModelConfigured(db, "owner_promise"))) return 0;
  running.add(db);
  try {
    const now = options.now ?? new Date();
    let offered = 0;
    for (const reply of newReplies(db, now)) if (await checkReply(db, reply, now, options.model)) offered += 1;
    return offered;
  } finally {
    running.delete(db);
  }
}

async function checkReply(db: RunnerDatabase, reply: OwnerReply, now: Date, injected?: TriageModel): Promise<boolean> {
  const timeZone = readUserTimeZone(db).time_zone;
  const time = (iso: string) => localDateTime(iso, timeZone);
  const openTodos = [...listTodos(db, { now }).open.map((todo) => todo.title), ...openTodoOffers(db)];
  const text = redactSensitiveText(reply.said.content).slice(0, 1000);
  let todo = "";
  let outcome = "none";
  try {
    const model = injected ?? createBrainModel(db, "owner_promise", { maxTokens: 2_000, timeoutMs: TIMEOUT_MS, maxRetries: 0, reasoning: "medium" });
    const { output } = await model({
      systemPrompt: OWNER_PROMISE_SYSTEM,
      userPrompt: ownerPromiseInput({
        now: time(reply.said.occurred_at), said: text, openTodos,
        chat: reply.chat.map((row) => ({ at: time(row.occurred_at), from: row.is_self ? "主人" : row.actor, text: redactSensitiveText(row.content).slice(0, 300) }))
      }),
      schema: {}, schemaId: "owner_promise.v1", attempt: 1, signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    todo = parseOwnerPromise(output, text);
    if (todo && openTodos.includes(todo)) todo = "";
    if (todo) outcome = "offer";
  } catch (error) {
    outcome = "failed";
    console.warn("[matters] owner promise check failed:", errorMessage(error));
  }
  db.sqlite.transaction(() => {
    createPiActionEvent(db, { action_id: reply.key, actor: "system", event_type: OWNER_PROMISE_CHECKED_EVENT, decision: outcome,
      payload_json: JSON.stringify({ matter_id: reply.matterId, external_event_id: reply.said.id }) });
    if (todo) createTodoOffer(db, { todo, said: text, chatId: reply.chatId, matterId: reply.matterId, eventId: reply.said.id, source: reply.source }, now);
  }).immediate();
  return todo !== "";
}

/** 还没看过的回复。同一句话可能同时作废几份草稿、记到几件事上，按聊天里的那条消息只看一次。 */
function newReplies(db: RunnerDatabase, now: Date): OwnerReply[] {
  const rows = db.sqlite.query<Reply, [string, string]>(
    `select id, matter_id, payload_json, created_at from matter_events
     where kind='owner_replied' and created_at >= ? and created_at <= ? order by id limit 200`
  ).all(new Date(now.getTime() - LOOKBACK_MS).toISOString(), new Date(now.getTime() - SETTLE_MS).toISOString());
  const out = new Map<string, OwnerReply>();
  for (const row of rows) {
    if (out.size >= PER_RUN) break;
    const reply = ownerReply(db, row);
    if (reply && !out.has(reply.key) && !checked(db, reply.key)) out.set(reply.key, reply);
  }
  return [...out.values()];
}

function ownerReply(db: RunnerDatabase, row: Reply): OwnerReply | null {
  const proposal = getActionProposal(db, cleanString((JSON.parse(row.payload_json) as { entity_id?: unknown }).entity_id));
  const chatId = proposal ? proposalChat(db, proposal)?.id ?? 0 : 0;
  const chat = chatId > 0 ? getInboxChat(db, chatId) : null;
  if (!chat) return null;
  const at = Date.parse(row.created_at);
  const recent = listInboxChatMessages(db, chatId, { newestFirst: true, limit: 60 })
    .sort((a, b) => a.occurred_at.localeCompare(b.occurred_at) || a.id - b.id);
  const said = recent.find((message) => message.is_self && Date.parse(message.occurred_at) === at);
  if (!said) return null;
  return {
    matterId: resolveMatterId(db, row.matter_id), chatId, source: chat.source, said, key: `owner_reply:${said.id}`,
    chat: recent.filter((message) => Date.parse(message.occurred_at) <= at + SETTLE_MS).slice(-CHAT_LINES)
  };
}

function checked(db: RunnerDatabase, key: string): boolean {
  return Boolean(db.sqlite.query("select 1 from pi_action_events where action_id=? and event_type=? limit 1").get(key, OWNER_PROMISE_CHECKED_EVENT));
}
