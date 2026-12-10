/**
 * ADR-XW-0102 §4.3：会话关联卡的数据与建卡。叶子模块：分拣（triageApply、triageCorrections）引用它，
 * 不能反过来引入分拣的实现，否则模块初始化会形成环。答复与 App 卡片在 ownSessionLinks.ts。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { createAttentionInboxItem, getAttentionInboxItem } from "../../db/repositories/intakeRuns.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { getInboxChatMessagesByIds } from "../../db/repositories/inbox/inboxEvents.ts";
import type { AppCard } from "../../app/appContract.ts";
import type { DecisionProposalInput } from "../inbox/triageApplyWrites.ts";
import type { PlannedDecision } from "../inbox/triageApply.ts";
import { readOwnSessionSummary } from "./ownSessionStore.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { agentSessionLabel, recentAgentSessionOptions } from "../../app/externalAgentSessions.ts";
import { bt } from "../../i18n/text.ts";

export const OWN_SESSION_LINK_INTENT = "own_session_link";
export const OWN_SESSION_LINK_CHOICES = ["continue", "new_issue", "done", "later", "ignore", "not_related"] as const;
export type OwnSessionLinkChoice = typeof OWN_SESSION_LINK_CHOICES[number];
/** 关联错了会话时改选：`continue:<会话 key>`，把话发进用户选的那个会话。 */
export const SWITCH_SESSION_PREFIX = "continue:";
const SWITCH_OPTION_LIMIT = 3;

export type OwnSessionLink = {
  inbox_chat_id: number; inbox_triage_run_id: number; decision_index: number;
  session_key: string; done: boolean; note: string;
  decision: Omit<PlannedDecision, "memories" | "related_session">;
  project: DecisionProposalInput["project"]; skill: DecisionProposalInput["skill"]; evidence: string[];
  /** session_key：实际发进的会话；用户改选了别的会话时与上面的 session_key 不同。 */
  resolution?: { choice: OwnSessionLinkChoice; proposal_id: string; fallback_reason: string; actor: string; at: string; session_key?: string; todo_id?: number };
};

export function createOwnSessionLinkItem(
  db: RunnerDatabase, input: DecisionProposalInput & { bundleId: number; intakeRunId: number }
): number {
  const { memories: _memories, related_session: related, ...decision } = input.decision;
  if (!related) throw new Error("decision has no related session");
  const link: OwnSessionLink = {
    inbox_chat_id: input.chat.id, inbox_triage_run_id: input.runId, decision_index: input.index,
    session_key: related.session_key, done: related.done, note: redactSensitiveText(related.note),
    decision, project: input.project ?? null, skill: input.skill ?? null, evidence: input.evidence
  };
  return createAttentionInboxItem(db, {
    source: input.chat.source, bundle_id: input.bundleId, intake_run_id: input.intakeRunId,
    title: requestTitle(link), summary: link.note, primary_intent: OWN_SESSION_LINK_INTENT,
    suggested_actions: [...choicesFor(link).map(choice => choice.id)], confidence: decision.confidence,
    urgency: decision.risk === "high" ? "high" : "", evidence_refs: input.evidence, schema_item: link
  }, input.now).id;
}

/** 这件事本身：对方要什么。 */
export function requestTitle(link: OwnSessionLink): string {
  const { decision } = link;
  if (decision.conclusion === "triage_issue") return redactSensitiveText(decision.issue?.title ?? decision.reason);
  if (decision.conclusion === "run_skill") return redactSensitiveText(link.skill?.summary ?? decision.reason);
  return redactSensitiveText(decision.purpose || decision.reason);
}

/**
 * 「已经做完了」始终可选：分拣没看出做完，用户自己办了也要能关掉；分拣认为做完时排第一。
 * 「先不做」：现在不办，记成一条待办，想做时再从待办里建任务。
 */
export function choicesFor(link: Pick<OwnSessionLink, "done" | "decision">): { id: OwnSessionLinkChoice; label: string }[] {
  const other = link.decision.conclusion === "reply_draft" ? bt("b.pi.ownSessions.ownSessionLinkItem.1") : bt("b.pi.ownSessions.ownSessionLinkItem.2");
  const later = { id: "later", label: bt("b.pi.ownSessions.ownSessionLinkItem.3") } as const;
  const ignore = { id: "ignore", label: bt("b.pi.ownSessions.ownSessionLinkItem.ignore") } as const;
  return link.done
    ? [{ id: "done", label: bt("b.pi.ownSessions.ownSessionLinkItem.4") }, { id: "continue", label: bt("b.pi.ownSessions.ownSessionLinkItem.5") }, { id: "new_issue", label: other }, later, ignore, { id: "not_related", label: bt("b.pi.ownSessions.ownSessionLinkItem.6") }]
    : [{ id: "continue", label: bt("b.pi.ownSessions.ownSessionLinkItem.5") }, { id: "new_issue", label: other }, { id: "done", label: bt("b.pi.ownSessions.ownSessionLinkItem.4") }, later, ignore, { id: "not_related", label: bt("b.pi.ownSessions.ownSessionLinkItem.6") }];
}

/** 给卡片的全部选项：固定四项之后，列几个最近的别的会话，玄武挑错会话时直接改到对的那个里接着做。 */
export function linkChoices(db: RunnerDatabase, link: OwnSessionLink): { id: string; label: string }[] {
  return [...choicesFor(link), ...switchOptions(db, link).map(option => ({
    id: `${SWITCH_SESSION_PREFIX}${option.key}`, label: bt("b.pi.ownSessions.ownSessionLinkItem.7", { value: option.title.slice(0, 40) })
  }))];
}

function switchOptions(db: RunnerDatabase, link: OwnSessionLink) {
  const projectName = link.project?.project_id
    ? db.sqlite.query<{ name: string }, [string]>("select name from projects where id=?").get(link.project.project_id)?.name : undefined;
  return recentAgentSessionOptions(db, { exclude: [link.session_key], projectName, limit: SWITCH_OPTION_LIMIT });
}

/** 分拣纠正块用：用户在这个会话里说过"不是那个会话"、或改到了别的会话的。 */
export function notRelatedLinkCorrections(db: RunnerDatabase, chatId: number, limit: number): { at: string; line: string }[] {
  const rows = db.sqlite.query<{ schema_item_json: string; updated_at: string }, [string, number, number]>(
    `select schema_item_json, updated_at from attention_inbox_items
     where primary_intent=? and json_valid(schema_item_json) and json_extract(schema_item_json,'$.inbox_chat_id')=?
       and (json_extract(schema_item_json,'$.resolution.choice')='not_related'
         or json_extract(schema_item_json,'$.resolution.session_key')<>json_extract(schema_item_json,'$.session_key'))
     order by updated_at desc limit ?`
  ).all(OWN_SESSION_LINK_INTENT, chatId, limit);
  return rows.map(row => {
    const link = JSON.parse(row.schema_item_json) as OwnSessionLink;
    const name = (key: string) => (readOwnSessionSummary(db, key)?.headline ?? agentSessionLabel(db, key)?.title ?? key).slice(0, 60);
    const head = bt("b.pi.ownSessions.ownSessionLinkItem.8", { value: requestTitle(link).slice(0, 60), name: name(link.session_key) });
    const moved = link.resolution?.session_key && link.resolution.session_key !== link.session_key ? link.resolution.session_key : "";
    return { at: row.updated_at, line: moved ? bt("b.pi.ownSessions.ownSessionLinkItem.9", { head, name: name(moved) }) : bt("b.pi.ownSessions.ownSessionLinkItem.10", { head }) };
  });
}

export function readOwnSessionLink(db: RunnerDatabase, id: number): { status: string; link: OwnSessionLink; updated_at: string } | null {
  const item = getAttentionInboxItem(db, id);
  if (!item || item.primary_intent !== OWN_SESSION_LINK_INTENT) return null;
  return { status: item.status, link: item.schema_item as OwnSessionLink, updated_at: item.updated_at };
}

/** 卡片上"玄武说的话"：对方要什么 + 你在那个会话里做到哪 + 问一句。 */
export function ownSessionLinkMessage(db: RunnerDatabase, link: OwnSessionLink): { headline: string; body: string; session: string } {
  const chat = getInboxChat(db, link.inbox_chat_id);
  const who = chat?.label || chat?.chat_key || bt("b.pi.ownSessions.ownSessionLinkItem.11");
  const { text: sessionText, line } = ownSessionDisplay(db, link.session_key, bt("b.pi.ownSessions.ownSessionLinkItem.12"));
  const ask = link.done ? bt("b.pi.ownSessions.ownSessionLinkItem.13") : bt("b.pi.ownSessions.ownSessionLinkItem.14", { sessionText });
  return {
    headline: bt("b.pi.ownSessions.ownSessionLinkItem.15", { who, requestTitle: requestTitle(link) }),
    body: `${link.note || bt("b.pi.ownSessions.ownSessionLinkItem.16", { sessionText })}\n${ask}`,
    session: line
  };
}

/** 给人看的会话名：优先桌面上的标题，没有上报记录才退回玄武的总结。 */
export function ownSessionDisplay(db: RunnerDatabase, key: string, fallback: string): { text: string; line: string } {
  const label = agentSessionLabel(db, key);
  if (label) return { text: bt("b.pi.ownSessions.ownSessionLinkItem.17", { title: label.title }), line: label.line };
  const session = readOwnSessionSummary(db, key);
  return session ? { text: bt("b.pi.ownSessions.ownSessionLinkItem.18", { headline: session.headline }), line: `${session.agent} · ${session.headline}` } : { text: fallback, line: key };
}

/** 发进原会话的话：对方原话 + 这次要做什么。 */
export function continuationText(db: RunnerDatabase, link: OwnSessionLink): string {
  const chat = getInboxChat(db, link.inbox_chat_id);
  const ids = link.decision.event_ids;
  const quoted = getInboxChatMessagesByIds(db, link.inbox_chat_id, ids).filter(message => !message.is_self)
    .map(message => `> ${message.content.replace(/\s+/g, " ").slice(0, 600)}`).join("\n");
  return [
    bt("b.pi.ownSessions.ownSessionLinkItem.21", { value: chat?.label || bt("b.pi.ownSessions.ownSessionLinkItem.11"), value2: chat?.source === "dingtalk" ? bt("b.pi.ownSessions.ownSessionLinkItem.19") : bt("b.pi.ownSessions.ownSessionLinkItem.20") }),
    quoted,
    "",
    bt("b.pi.ownSessions.ownSessionLinkItem.22", { requestTitle: requestTitle(link) })
  ].join("\n").slice(0, 3800);
}

/** 手机 App 的卡片：单选 + 一个确认按钮（沿用 inbox_decision 主题，旧 App 也能显示）。 */
export function ownSessionLinkCard(db: RunnerDatabase, id: number): AppCard | null {
  const current = readOwnSessionLink(db, id);
  if (!current || current.status !== "new") return null;
  const message = ownSessionLinkMessage(db, current.link);
  const choices = linkChoices(db, current.link);
  return {
    schema: "app.card.v1", id: `own-session-link:${id}`, kind: "decide", tone: "wait", label: bt("b.pi.ownSessions.ownSessionLinkItem.23"),
    subject_ref: { type: "inbox_decision", id: `own-session-link:${id}` }, headline: message.headline, body: message.body,
    evidence: [{ label: bt("b.pi.ownSessions.ownSessionLinkItem.24"), text: message.session }],
    choices: choices.map(choice => ({ id: choice.id, label: choice.label })), default_choice: choices[0]!.id,
    risk: "low", primary: { label: bt("b.pi.ownSessions.ownSessionLinkItem.25"), decision: "approve" }, secondary: [], updated_at: current.updated_at
  };
}
