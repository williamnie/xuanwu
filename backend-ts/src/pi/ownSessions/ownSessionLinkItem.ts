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
import { agentSessionLabel } from "../../app/externalAgentSessions.ts";

export const OWN_SESSION_LINK_INTENT = "own_session_link";
export const OWN_SESSION_LINK_CHOICES = ["continue", "new_issue", "done", "not_related"] as const;
export type OwnSessionLinkChoice = typeof OWN_SESSION_LINK_CHOICES[number];

export type OwnSessionLink = {
  inbox_chat_id: number; inbox_triage_run_id: number; decision_index: number;
  session_key: string; done: boolean; note: string;
  decision: Omit<PlannedDecision, "memories" | "related_session">;
  project: DecisionProposalInput["project"]; skill: DecisionProposalInput["skill"]; evidence: string[];
  resolution?: { choice: OwnSessionLinkChoice; proposal_id: string; fallback_reason: string; actor: string; at: string };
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

/** 「已经做完了」始终可选：分拣没看出做完，用户自己办了也要能关掉；分拣认为做完时排第一。 */
export function choicesFor(link: Pick<OwnSessionLink, "done" | "decision">): { id: OwnSessionLinkChoice; label: string }[] {
  const other = link.decision.conclusion === "reply_draft" ? "另起草回复" : "另开一个任务";
  return link.done
    ? [{ id: "done", label: "已经做完了" }, { id: "continue", label: "接着在那个会话里做" }, { id: "new_issue", label: other }, { id: "not_related", label: "不是这个" }]
    : [{ id: "continue", label: "接着在那个会话里做" }, { id: "new_issue", label: other }, { id: "done", label: "已经做完了" }, { id: "not_related", label: "不是这个" }];
}

/** 分拣纠正块用：用户在这个会话里说过"不是那个会话"的。 */
export function notRelatedLinkCorrections(db: RunnerDatabase, chatId: number, limit: number): { at: string; line: string }[] {
  const rows = db.sqlite.query<{ schema_item_json: string; updated_at: string }, [string, number, number]>(
    `select schema_item_json, updated_at from attention_inbox_items
     where primary_intent=? and json_valid(schema_item_json) and json_extract(schema_item_json,'$.inbox_chat_id')=?
       and json_extract(schema_item_json,'$.resolution.choice')='not_related'
     order by updated_at desc limit ?`
  ).all(OWN_SESSION_LINK_INTENT, chatId, limit);
  return rows.map(row => {
    const link = JSON.parse(row.schema_item_json) as OwnSessionLink;
    const session = readOwnSessionSummary(db, link.session_key);
    return { at: row.updated_at, line: `把「${requestTitle(link).slice(0, 60)}」关联到用户自己的会话「${(session?.headline ?? link.session_key).slice(0, 60)}」，用户说不是同一件事` };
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
  const who = chat?.label || chat?.chat_key || "对方";
  const { text: sessionText, line } = ownSessionDisplay(db, link.session_key, "那个会话");
  const ask = link.done ? "这件事是不是已经做完了？" : `要接着在${sessionText}里做吗？`;
  return {
    headline: `${who}：${requestTitle(link)}`,
    body: `${link.note || `我看这件事和你在${sessionText}里做的有关。`}\n${ask}`,
    session: line
  };
}

/** 给人看的会话名：优先桌面上的标题，没有上报记录才退回玄武的总结。 */
export function ownSessionDisplay(db: RunnerDatabase, key: string, fallback: string): { text: string; line: string } {
  const label = agentSessionLabel(db, key);
  if (label) return { text: `「${label.title}」`, line: label.line };
  const session = readOwnSessionSummary(db, key);
  return session ? { text: `「${session.headline}」`, line: `${session.agent} · ${session.headline}` } : { text: fallback, line: key };
}

/** 发进原会话的话：对方原话 + 这次要做什么。 */
export function continuationText(db: RunnerDatabase, link: OwnSessionLink): string {
  const chat = getInboxChat(db, link.inbox_chat_id);
  const ids = link.decision.event_ids;
  const quoted = getInboxChatMessagesByIds(db, link.inbox_chat_id, ids).filter(message => !message.is_self)
    .map(message => `> ${message.content.replace(/\s+/g, " ").slice(0, 600)}`).join("\n");
  return [
    `（玄武转来）${chat?.label || "对方"} 在${chat?.source === "dingtalk" ? "钉钉" : "消息"}里说：`,
    quoted,
    "",
    `这和这个会话在做的是同一件事，请接着做：${requestTitle(link)}`
  ].join("\n").slice(0, 3800);
}

/** 手机 App 的卡片：单选 + 一个确认按钮（沿用 inbox_decision 主题，旧 App 也能显示）。 */
export function ownSessionLinkCard(db: RunnerDatabase, id: number): AppCard | null {
  const current = readOwnSessionLink(db, id);
  if (!current || current.status !== "new") return null;
  const message = ownSessionLinkMessage(db, current.link);
  const choices = choicesFor(current.link);
  return {
    schema: "app.card.v1", id: `own-session-link:${id}`, kind: "decide", tone: "wait", label: "要你定 · 你在做的事",
    subject_ref: { type: "inbox_decision", id: `own-session-link:${id}` }, headline: message.headline, body: message.body,
    evidence: [{ label: "你的会话", text: message.session }],
    choices: choices.map(choice => ({ id: choice.id, label: choice.label })), default_choice: choices[0]!.id,
    risk: "low", primary: { label: "就这样", decision: "approve" }, secondary: [], updated_at: current.updated_at
  };
}
