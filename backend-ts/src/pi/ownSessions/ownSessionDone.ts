/**
 * ADR-XW-0102 §4.4：你在自己的会话里已经把某件"等你处理的事"做了——先问你，再关。
 *
 * 等你处理的事：还没开始的分拣 issue（status=triage），以及还在等你点头的分拣提案（回复草稿、技能执行、建 issue）。
 * 会话总结时由模型判断覆盖了哪些（covers），每条出一张"做过了"卡：关掉 / 留着。
 * 留着的同一件事 7 天内不再因同一个会话问；已经在跑的 issue 不在候选里。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { createContextBundle } from "../../db/repositories/contextBundles.ts";
import { createAttentionInboxItem, createIntakeRun, getAttentionInboxItem } from "../../db/repositories/intakeRuns.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { getActionProposal, listActionProposals, rejectActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { getIssue } from "../../db/repositories/issues.ts";
import type { AppCard } from "../../app/appContract.ts";
import { recordBrainEvent } from "../brain/brainLedger.ts";
import { recordHandledElsewhere } from "../feedback/behaviorFeedback.ts";
import { keywordTokens } from "./ownSessionRelevance.ts";
import { ownSessionDisplay } from "./ownSessionLinkItem.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { bt } from "../../i18n/text.ts";

export const OWN_SESSION_DONE_INTENT = "own_session_done";
export const OWN_SESSION_DONE_ACTOR = "own_session";
const WAITING_DAYS = 7;
const WAITING_LIMIT = 10;
const KEEP_COOLDOWN_MS = 7 * 86_400_000;
const PROPOSAL_TYPES = new Set(["message.reply_draft", "skill.run", "issue.create"]);

export type WaitingTarget = { kind: "issue" | "proposal"; id: string; title: string; from: string; created_at: string; event_ids: number[] };
export type WaitingItem = WaitingTarget & { ref: string };
export type OwnSessionDone = {
  session_key: string; target: WaitingTarget; note: string;
  resolution?: { close: boolean; actor: string; at: string };
};

function chatLabel(db: RunnerDatabase, ref: string): string {
  const id = Number(/^inbox_chat:(\d+)$/.exec(ref)?.[1] ?? 0);
  const chat = id > 0 ? getInboxChat(db, id) : null;
  return chat ? chat.label || chat.chat_key : "";
}

/** 和这段会话文字有关的"等你处理的事"，按关键词重合度排，最多 10 条，编号 w1…。 */
export function waitingItems(db: RunnerDatabase, now: Date, sessionText: string): WaitingItem[] {
  const since = new Date(now.getTime() - WAITING_DAYS * 86_400_000).toISOString();
  const issues = db.sqlite.query<{ id: number; title: string; source_turn_id: string; source_excerpt: string; created_at: string }, [string]>(
    `select id, title, source_turn_id, source_excerpt, created_at from issues
     where status='triage' and source_turn_id like 'inbox_chat:%' and julianday(created_at)>=julianday(?)
     order by created_at desc limit 50`
  ).all(since).map((row): WaitingTarget => ({ kind: "issue", id: String(row.id), title: row.title, from: chatLabel(db, row.source_turn_id),
    created_at: row.created_at, event_ids: eventIds(row.source_excerpt.split("\n")) }));
  const proposals = listActionProposals(db, { status: "proposed" })
    .filter(row => row.origin === "inbox" && row.created_at >= since && row.actions.length === 1 && PROPOSAL_TYPES.has(row.actions[0]!.type))
    .map((row): WaitingTarget => ({ kind: "proposal", id: row.id, title: row.summary, from: chatLabel(db, row.source_item_ids[0] ?? ""),
      created_at: row.created_at, event_ids: eventIds(row.evidence_refs) }));
  const words = keywordTokens(sessionText);
  return [...issues, ...proposals]
    .filter(target => target.event_ids.length > 0)
    .map(target => {
      let shared = 0;
      for (const token of keywordTokens(`${target.title} ${target.from}`)) if (words.has(token)) shared++;
      return { target, shared };
    })
    .filter(item => item.shared >= 2)
    .sort((a, b) => b.shared - a.shared || b.target.created_at.localeCompare(a.target.created_at))
    .slice(0, WAITING_LIMIT)
    .map((item, index) => ({ ...item.target, ref: `w${index + 1}` }));
}

function eventIds(refs: string[]): number[] {
  return [...new Set(refs.flatMap(ref => {
    const match = /^external_event:(\d+)$/.exec(ref.trim());
    return match ? [Number(match[1])] : [];
  }))];
}

function stillOpen(db: RunnerDatabase, target: WaitingTarget): boolean {
  if (target.kind === "issue") return getIssue(db, Number(target.id))?.status === "triage";
  return getActionProposal(db, target.id)?.status === "proposed";
}

/** 模型说某个会话覆盖了哪些 w 编号：每条出一张卡（同一件事已有待处理卡、或近 7 天你说过留着的，不再出）。 */
export function createOwnSessionDoneItems(
  db: RunnerDatabase, sessionKey: string, covers: { ref: string; note: string }[], waiting: WaitingItem[], now: Date
): number {
  let created = 0;
  for (const cover of covers) {
    const target = waiting.find(item => item.ref === cover.ref.trim());
    if (!target || !stillOpen(db, target)) continue;
    const { ref: _ref, ...plain } = target;
    db.transaction(() => {
      const previous = db.sqlite.query<{ status: string; updated_at: string; session: string }, [string, string, string]>(
        `select status, updated_at, json_extract(schema_item_json,'$.session_key') as session from attention_inbox_items
         where primary_intent=? and json_valid(schema_item_json)
           and json_extract(schema_item_json,'$.target.kind')=? and json_extract(schema_item_json,'$.target.id')=?`
      ).all(OWN_SESSION_DONE_INTENT, plain.kind, plain.id);
      if (previous.some(row => row.status === "new"
        || (row.status === "ignored" && row.session === sessionKey && now.getTime() - Date.parse(row.updated_at) < KEEP_COOLDOWN_MS))) return;
      const done: OwnSessionDone = { session_key: sessionKey, target: plain, note: redactSensitiveText(cover.note.trim()).slice(0, 300) };
      const bundle = createContextBundle(db, { source: "own_session", created_by: "system", reason: OWN_SESSION_DONE_INTENT,
        trigger: "schedule", event_refs: plain.event_ids, evidence_refs: [`own_session:${sessionKey}`, ...plain.event_ids.map(id => `external_event:${id}`)], source_query: { session_key: sessionKey },
        window: { from: plain.created_at, to: now.toISOString() } }, now);
      const run = createIntakeRun(db, { bundle_id: bundle.id, skill_id: "own_session.done.v1", status: "succeeded" }, now);
      createAttentionInboxItem(db, { source: "own_session", bundle_id: bundle.id, intake_run_id: run.id,
        title: plain.title, summary: done.note, primary_intent: OWN_SESSION_DONE_INTENT,
        suggested_actions: ["own_session_close", "own_session_keep"], confidence: 1,
        evidence_refs: [`own_session:${sessionKey}`], schema_item: done }, now);
      created++;
    }).immediate();
  }
  return created;
}

export function readOwnSessionDone(db: RunnerDatabase, id: number): { status: string; done: OwnSessionDone; updated_at: string } | null {
  const item = getAttentionInboxItem(db, id);
  if (!item || item.primary_intent !== OWN_SESSION_DONE_INTENT) return null;
  return { status: item.status, done: item.schema_item as OwnSessionDone, updated_at: item.updated_at };
}

export function ownSessionDoneMessage(db: RunnerDatabase, done: OwnSessionDone): { headline: string; body: string; session: string } {
  const { text: sessionText, line } = ownSessionDisplay(db, done.session_key, bt("b.pi.ownSessions.ownSessionDone.1"));
  const what = done.target.kind === "issue" ? bt("b.pi.ownSessions.ownSessionDone.2") : bt("b.pi.ownSessions.ownSessionDone.3");
  return {
    headline: `${done.target.from ? bt("b.pi.ownSessions.ownSessionDone.4", { from: done.target.from }) : ""}${done.target.title}`,
    body: bt("b.pi.ownSessions.ownSessionDone.6", { value: done.note || bt("b.pi.ownSessions.ownSessionDone.5", { sessionText }), what }),
    session: line
  };
}

export type OwnSessionDoneDeps = { cancelIssue: (issueId: number, actor: string) => Promise<void> };

export async function respondOwnSessionDone(
  db: RunnerDatabase, deps: OwnSessionDoneDeps, id: number, close: boolean, actor: string, now = new Date()
): Promise<{ id: number; closed: boolean }> {
  if (!actor || /^(system|pi|gate|inbox_autonomy)(:|$)/i.test(actor)) throw new OwnSessionDoneError(403, "user required");
  const current = readOwnSessionDone(db, id);
  if (!current) throw new OwnSessionDoneError(404, bt("b.pi.ownSessions.ownSessionDone.7"));
  if (current.status !== "new") throw new OwnSessionDoneError(409, bt("b.pi.ownSessions.ownSessionDone.8"));
  const { done } = current;
  let closed = false;
  if (close && stillOpen(db, done.target)) {
    if (done.target.kind === "issue") await deps.cancelIssue(Number(done.target.id), actor);
    else rejectActionProposal(db, done.target.id, OWN_SESSION_DONE_ACTOR, bt("b.pi.ownSessions.ownSessionDone.9", { session_key: done.session_key }));
    closed = true;
  }
  const resolution = { close, actor, at: now.toISOString() };
  db.sqlite.run("update attention_inbox_items set status=?, schema_item_json=?, updated_at=? where id=?",
    [close ? "actioned" : "ignored", JSON.stringify({ ...done, resolution }), now.toISOString(), id]);
  createPiActionEvent(db, { action_id: `own_session_done:${id}`, actor, event_type: "own_session.done_response",
    decision: close ? "close" : "keep", payload_json: JSON.stringify({ attention_item_id: id, target: done.target, session_key: done.session_key }) });
  recordBrainEvent(db, {
    origin: "owner_decision", kind: "own_session_done", subjectRef: `own_session:${done.session_key}`, now,
    title: bt("b.pi.ownSessions.ownSessionDone.13", { value: close ? bt("b.pi.ownSessions.ownSessionDone.10") : bt("b.pi.ownSessions.ownSessionDone.11"), title: done.target.title, value2: close ? bt("b.pi.ownSessions.ownSessionDone.12") : "" }),
    detail: { attention_item_id: id, target: done.target, closed }
  });
  if (close && closed) {
    recordHandledElsewhere(db, {
      signalKind: "own_session_done",
      subjectRef: `${done.target.kind}:${done.target.id}`,
      actor: OWN_SESSION_DONE_ACTOR,
      itemCreatedAt: done.target.created_at,
      actedAt: now.toISOString(),
      summary: done.target.title,
      detail: { session_key: done.session_key, note: done.note, attention_item_id: id },
      now
    });
  }
  return { id, closed };
}

/** 手机 App 的卡片：关掉 / 留着（沿用 inbox_decision 主题，旧 App 也能显示）。 */
export function ownSessionDoneCard(db: RunnerDatabase, id: number): AppCard | null {
  const current = readOwnSessionDone(db, id);
  if (!current || current.status !== "new") return null;
  const message = ownSessionDoneMessage(db, current.done);
  return {
    schema: "app.card.v1", id: `own-session-done:${id}`, kind: "decide", tone: "wait", label: bt("b.pi.ownSessions.ownSessionDone.14"),
    subject_ref: { type: "inbox_decision", id: `own-session-done:${id}` }, headline: message.headline, body: message.body,
    evidence: [{ label: bt("b.pi.ownSessions.ownSessionDone.15"), text: message.session }],
    risk: "low", primary: { label: bt("b.pi.ownSessions.ownSessionDone.10"), decision: "approve" }, secondary: [{ label: bt("b.pi.ownSessions.ownSessionDone.11"), decision: "reject" }],
    updated_at: current.updated_at
  };
}

export class OwnSessionDoneError extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = "OwnSessionDoneError"; }
}
