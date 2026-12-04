/**
 * ADR-XW-0103 §6：等用户处理的事，以及用户是不是已经动手了。只读、不调模型。
 * 卡片照常出；这里的结果只影响卡上的一句话、能不能自动执行、要不要提醒。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { getInboxChatMessagesByIds } from "../../db/repositories/inbox/inboxEvents.ts";
import { listActionProposals, type ActionProposalRecord } from "../../db/repositories/pi/actionProposals.ts";
import { agentSessionLabel } from "../../app/externalAgentSessions.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { messageFeatures } from "../precedents/handlingCases.ts";
import { repliesToSomeoneElse } from "../inbox/selfReplyAddressee.ts";
import { keywordTokens } from "../ownSessions/ownSessionRelevance.ts";

export type OpenMatter = { ref: string; title: string; chat_id: number; who: string; event_ids: number[]; created_at: string };
export type OwnWork = { session_key: string; title: string; at: string };

const PROPOSAL_TYPES = new Set(["issue.create", "skill.run", "message.reply_draft"]);
const ASK_INTENTS = ["precedent_ask", "own_session_link"];
const DAY_MS = 86_400_000;
/** 出卡前这么久以内动的手也算：用户常在卡片出来之前就开始了。 */
export const BEFORE_CARD_MS = 15 * 60_000;
/** 没有分支或提交号可对时，用户发给 agent 的话要和这件事重合这么多个词。 */
const SHARED_TOKENS = 5;

export function listOpenMatters(db: RunnerDatabase, now: Date, withinDays = 3): OpenMatter[] {
  const since = new Date(now.getTime() - withinDays * DAY_MS).toISOString();
  const proposals = listActionProposals(db, { status: "proposed" })
    .filter((row) => row.origin === "inbox" && row.actions.length === 1 && PROPOSAL_TYPES.has(row.actions[0]!.type) && Date.parse(row.created_at) >= Date.parse(since))
    .map((row) => proposalMatter(db, row));
  const asks = db.sqlite.query<{ id: number; title: string; evidence_refs_json: string; chat_id: number; created_at: string }, string[]>(
    `select id, title, evidence_refs_json, coalesce(json_extract(schema_item_json,'$.inbox_chat_id'),0) as chat_id, created_at from attention_inbox_items
     where status='new' and primary_intent in (${ASK_INTENTS.map(() => "?").join(",")}) and json_valid(schema_item_json) and julianday(created_at)>=julianday(?)`
  ).all(...ASK_INTENTS, since).map((row) => matter(db, `attention:${row.id}`, row.title, row.chat_id, JSON.parse(row.evidence_refs_json) as string[], row.created_at));
  const issues = db.sqlite.query<{ id: number; title: string; source_turn_id: string; source_excerpt: string; created_at: string }, [string]>(
    "select id, title, source_turn_id, source_excerpt, created_at from issues where status='triage' and source_turn_id like 'inbox_chat:%' and julianday(created_at)>=julianday(?)"
  ).all(since).map((row) => matter(db, `issue:${row.id}`, row.title, chatId(row.source_turn_id), row.source_excerpt.split("\n"), row.created_at));
  return [...proposals, ...asks, ...issues].filter((item) => item.chat_id > 0)
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.ref.localeCompare(b.ref));
}

export function proposalMatter(db: RunnerDatabase, row: ActionProposalRecord): OpenMatter {
  return matter(db, `proposal:${row.id}`, row.summary, chatId(row.source_item_ids[0] ?? ""), row.evidence_refs, row.created_at);
}

/** 用户自己开的会话里，最近有没有在做这件事。直接读上报的轮次，不等空闲后的总结。 */
export function ownWorkOn(db: RunnerDatabase, item: OpenMatter, now: Date): OwnWork | null {
  const text = getInboxChatMessagesByIds(db, item.chat_id, item.event_ids).map((message) => message.content).join("\n");
  const features = messageFeatures(`${item.title}\n${text}`);
  const keys = [...features.branches, ...features.commits.map((commit) => commit.slice(0, 7))].map((key) => key.toLowerCase());
  const words = keywordTokens(`${item.title}\n${text.slice(0, 600)}`);
  const from = new Date(Date.parse(item.created_at) - BEFORE_CARD_MS).toISOString();
  const turn = recentTurns(db, from, now.toISOString()).find((row) => {
    const said = `${row.user_text}\n${row.branch}`.toLowerCase();
    if (keys.length > 0) return keys.some((key) => said.includes(key));
    let shared = 0;
    for (const token of keywordTokens(row.user_text)) if (words.has(token) && ++shared >= SHARED_TOKENS) return true;
    return false;
  });
  return turn ? { session_key: turn.session_key, title: redactSensitiveText(agentSessionLabel(db, turn.session_key)?.title ?? "").slice(0, 40), at: turn.at } : null;
}

type TurnRow = { session_key: string; user_text: string; branch: string; at: string };
function recentTurns(db: RunnerDatabase, from: string, to: string): TurnRow[] {
  return db.sqlite.query<TurnRow, [string, string, string, string]>(
    `select * from (
       select 'codex:'||session_id as session_key, user_text, branch, started_at as at from agent_turns
         where origin='desktop_hook' and started_at<>'' and julianday(started_at)>=julianday(?) and julianday(started_at)<=julianday(?)
       union all
       select t.session_key, t.user_text, coalesce(s.branch,''), t.prompted_at from external_agent_turns t left join external_agent_sessions s on s.id=t.session_key
         where t.prompted_at<>'' and julianday(t.prompted_at)>=julianday(?) and julianday(t.prompted_at)<=julianday(?)
     ) where user_text<>'' order by at desc limit 200`
  ).all(from, to, from, to);
}

/** 事情建好之后，用户在这个会话里回过。群里明显在回别人的不算。 */
export function repliedSince(db: RunnerDatabase, item: OpenMatter, now: Date): boolean {
  const replies = db.sqlite.query<{ content: string; actor: string }, [number, string, string]>(
    "select content, actor from external_events where inbox_chat_id=? and is_self=1 and julianday(occurred_at)>julianday(?) and julianday(occurred_at)<=julianday(?)"
  ).all(item.chat_id, item.created_at, now.toISOString());
  if (replies.length === 0 || getInboxChat(db, item.chat_id)?.chat_type !== "group") return replies.length > 0;
  const senders = getInboxChatMessagesByIds(db, item.chat_id, item.event_ids).filter((message) => !message.is_self).map((message) => message.actor);
  return replies.some((reply) => !repliesToSomeoneElse(reply, senders));
}

/** 对方又来说同一件事：后来的消息被分拣判为「已有未完成事项」。 */
export function askedAgainSince(db: RunnerDatabase, item: OpenMatter): boolean {
  return Boolean(db.sqlite.query(
    "select 1 from inbox_decisions where inbox_chat_id=? and conclusion='ignore' and reason='self_handled' and status='active' and julianday(created_at)>julianday(?) limit 1"
  ).get(item.chat_id, item.created_at));
}

function matter(db: RunnerDatabase, ref: string, title: string, chat_id: number, refs: string[], created_at: string): OpenMatter {
  const chat = chat_id > 0 ? getInboxChat(db, chat_id) : null;
  return { ref, title: redactSensitiveText(title).replace(/\s+/g, " ").slice(0, 120), chat_id: chat?.id ?? 0, who: chat?.label || chat?.chat_key || "",
    event_ids: [...new Set(refs.flatMap((value) => /^external_event:(\d+)$/.exec(value.trim())?.[1] ?? []).map(Number))], created_at };
}

function chatId(ref: string): number {
  return Number(/^inbox_chat:(\d+)$/.exec(ref)?.[1] ?? 0);
}
