/**
 * 玄武替你把话转进你自己的会话（会话关联卡选「接着做」，ADR-XW-0102 §4.3）之后，这件事不建任务、没有 Run，
 * 关联卡也处理掉了——原来玄武里就再也看不到它。这里按那条续聊的状态出卡：
 * - 送出后到跑完：「在跑」（计入顶部在跑数）；电脑上要授权时「待电脑授权」；
 * - 跑完：立刻「跑完了 / 在问你」，不等桌面未读的延迟（这件事是玄武转进去的，你多半没在电脑前）；
 * - 没送进去（且没退回另开任务）：「没送进会话」，写明原因。
 * 卡片 id 与桌面会话卡相同（agent_session:<key>），同一会话只出一张；「先不看」照旧标记已看。
 * 只看会话里最新的一条续聊，你之后自己在会话里说了话、或从手机接着聊，就回到桌面会话卡的规则。
 */
import type { RunnerDatabase } from "../db/database.ts";
import type { AppCard } from "./appContract.ts";
import { latestDesktopTurn } from "./desktopTurnStore.ts";
import { agentSessionCardId, agentSessionLabel, resumeCommandFor, unseenAgentSessionCards } from "./externalAgentSessions.ts";
import type { ExternalAgent } from "./sessionContinuationTypes.ts";
import { agentReplyAsksUser, summarizeAgentReply } from "./agentSessionSummary.ts";
import { terminalContinuation } from "./sessionContinuationStore.ts";
import { continuationApprovalCards } from "./continuationApprovals.ts";
import { bt } from "../i18n/text.ts";

/** 会话关联卡发续聊时用的 client_message_id 前缀（后接关联卡的 attention item id）。 */
export const OWN_SESSION_LINK_MESSAGE_PREFIX = "own-session-link-";
/** 标记由玄武转入的续聊结果卡（跑完 / 在问你 / 没送进），用于通知回流，不受普通桌面会话静默开关影响。 */
export const LINKED_CONTINUATION_INTENT = "linked_continuation";
const KEEP_DAYS = 3;

type Row = {
  session_key: string; client_message_id: string; status: string; reason: string; turn_seq: number; updated_at: string;
  agent: ExternalAgent; session_id: string; last_turn_at: string; seen_at: string;
};

export function linkedContinuationCards(db: RunnerDatabase, now = new Date()): Array<{ key: string; card: AppCard }> {
  const since = new Date(now.getTime() - KEEP_DAYS * 86_400_000).toISOString();
  const rows = db.sqlite.query<Row, [string, string]>(`select m.session_key, m.client_message_id, m.status, m.reason, m.turn_seq, m.updated_at,
      s.agent, s.session_id, s.last_turn_at, s.seen_at
    from external_agent_messages m join external_agent_sessions s on s.id=m.session_key
    where m.client_message_id like ? and m.updated_at>=?
      and m.id=(select x.id from external_agent_messages x where x.session_key=m.session_key order by x.created_at desc, x.id desc limit 1)`)
    .all(`${OWN_SESSION_LINK_MESSAGE_PREFIX}%`, since);
  return rows.flatMap(row => {
    const card = cardFor(db, row);
    return card ? [{ key: row.session_key, card }] : [];
  });
}

/** 网页首页「你的会话」：桌面会话在问你的，加上玄武转进你会话的续聊（同一会话以后者为准），新的在前。 */
export function homeAgentSessionCards(db: RunnerDatabase, now = new Date()): AppCard[] {
  const cards = new Map(unseenAgentSessionCards(db, now).filter(item => item.card.kind === "decide").map(item => [item.key, item.card]));
  for (const item of linkedContinuationCards(db, now)) cards.set(item.key, item.card);
  // 续聊里 agent 在等你授权：同一会话以这一行为准，点「看会话」到会话页直接作答；到点 agent 自己会拒绝，所以不给「先不看」。
  for (const { card } of continuationApprovalCards(db, now)) {
    const key = card.subject_ref?.id;
    if (key) cards.set(key, { ...card, id: agentSessionCardId(key), tone: "wait", secondary: [] });
  }
  return [...cards.values()].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}

function cardFor(db: RunnerDatabase, row: Row): AppCard | null {
  const link = linkItem(db, row.client_message_id);
  const session = agentSessionLabel(db, row.session_key);
  const sessionTitle = session ? bt("b.app.linkedSessionContinuations.1", { title: session.title }) : bt("b.app.linkedSessionContinuations.2");
  const base = {
    schema: "app.card.v1" as const, id: agentSessionCardId(row.session_key),
    subject_ref: { type: "agent_session" as const, id: row.session_key },
    headline: link.title || session?.title || bt("b.app.linkedSessionContinuations.3", { agent: row.agent }),
    ...(session ? { source: session.line } : {}),
    risk: "low" as const, primary_navigation: { label: bt("b.app.linkedSessionContinuations.4"), action: "open_session" as const },
    resume_command: resumeCommandFor(row.agent, row.session_id)
  };
  const seen = [{ label: bt("b.app.linkedSessionContinuations.5"), decision: "approve" as const }];
  if (!terminalContinuation(row.status)) {
    if (row.status === "waiting_approval") {
      // 仍算在跑，不给「回复」；授权本身另有一张加急卡（continuationApprovals.ts）。
      return { ...base, kind: "running", tone: "wait", label: bt("b.app.linkedSessionContinuations.6", { agent: row.agent }),
        body: bt("b.app.linkedSessionContinuations.7", { sessionTitle, agent: row.agent }), secondary: [], updated_at: row.updated_at };
    }
    const queued = row.status === "sending" && Boolean(row.reason);
    return { ...base, kind: "running", tone: "run", ...(queued ? { intent: "queued" } : {}), label: queued ? bt("b.app.feedProjection.queued") : bt("b.app.linkedSessionContinuations.8"),
      body: bt("b.app.linkedSessionContinuations.9", { sessionTitle, agent: row.agent }),
      progress: { stage: queued ? row.reason : bt("b.app.linkedSessionContinuations.10") }, secondary: [], updated_at: row.updated_at };
  }
  if (row.status === "failed") {
    // 发送当场失败时关联卡已经退回另开任务 / 起草，任务那边看得到，不再重复提示。
    if (link.fallback || row.updated_at <= row.seen_at) return null;
    return { ...base, kind: "decide", tone: "problem", intent: LINKED_CONTINUATION_INTENT, label: bt("b.app.linkedSessionContinuations.11", { agent: row.agent }),
      body: row.reason || bt("b.app.linkedSessionContinuations.12"), secondary: seen, updated_at: row.updated_at };
  }
  const turn = latestDesktopTurn(db, row.session_key);
  if (!turn || turn.seq !== row.turn_seq || !turn.finished_at || row.last_turn_at <= row.seen_at) return null;
  const question = agentReplyAsksUser(turn.assistant_text);
  const summary = summarizeAgentReply(turn.assistant_text);
  return { ...base, kind: question ? "decide" : "delivered", tone: question ? "wait" : "done", intent: LINKED_CONTINUATION_INTENT,
    label: `${row.agent} · ${question ? bt("b.app.linkedSessionContinuations.13") : bt("b.app.linkedSessionContinuations.14")}`, ...(summary ? { body: summary } : {}),
    secondary: seen, updated_at: row.last_turn_at };
}

function linkItem(db: RunnerDatabase, clientMessageId: string): { title: string; fallback: boolean } {
  const id = Number(clientMessageId.slice(OWN_SESSION_LINK_MESSAGE_PREFIX.length));
  if (!Number.isSafeInteger(id) || id <= 0) return { title: "", fallback: false };
  const item = db.sqlite.query<{ title: string; schema_item_json: string }, [number]>(
    "select title, schema_item_json from attention_inbox_items where id=?").get(id);
  if (!item) return { title: "", fallback: false };
  let fallback = false;
  try { fallback = Boolean(JSON.parse(item.schema_item_json || "{}")?.resolution?.fallback_reason); } catch { /* 旧数据 */ }
  return { title: item.title, fallback };
}
