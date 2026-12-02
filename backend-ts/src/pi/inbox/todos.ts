/**
 * 用户本人的待办（attention_inbox_items.kind=todo）：列表、重新打开，以及从提案「记成待办」。
 *
 * 开着的待办在网页只出现在「待办」一节，在 App 另以「待办」卡出现在动态（不计入「等你」）；关掉（你点完成 / 忽略、
 * 你回了对方后玄武顺手关掉）之后只在这里能看到。列表给 Web「待我处理」和 App 的待办面板共用。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { createContextBundle } from "../../db/repositories/contextBundles.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { getInboxDecisionByProposal } from "../../db/repositories/inbox/inboxDecisions.ts";
import { createAttentionInboxItem, createIntakeRun, getAttentionInboxItem, updateAttentionInboxItemStatus } from "../../db/repositories/intakeRuns.ts";
import type { ActionProposalRecord } from "../../db/repositories/pi/actionProposals.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { proposalChat } from "../actions/inboxAutonomy.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString } from "../../util/values.ts";
import { ITEMS_CLOSED_EVENT, ITEMS_REOPENED_EVENT } from "./replyClose.ts";
import { bt } from "../../i18n/text.ts";

export const TODO_REOPENED_EVENT = "inbox.todo_reopened";
export const TODO_FROM_PROPOSAL_EVENT = "inbox.todo_from_proposal";
const TODO_SKILL_ID = "xw.inbox-todo-from-proposal.v1";

/** 怎么关掉的：你点的完成 / 忽略、你回了对方后玄武关的、你跟玄武说办完了。 */
export type TodoClosedBy = "you" | "reply" | "tell" | "";
export type TodoView = {
  id: number;
  title: string;
  summary: string;
  status: "open" | "done" | "dismissed";
  created_at: string;
  closed_at: string | null;
  closed_by: TodoClosedBy;
  /** 自动关掉时玄武给的理由（例如「你已经回复了」）。 */
  closed_why: string;
  due_at: string;
  chat: { id: number; label: string; source: string } | null;
};
export type TodoList = { open: TodoView[]; closed: TodoView[]; closed_days: number };

type Row = { id: number; title: string; summary: string; status: string; schema_item_json: string; created_at: string; updated_at: string };

const OPEN_LIMIT = 100;
const CLOSED_LIMIT = 50;

export function listTodos(db: RunnerDatabase, input: { days?: number; now?: Date } = {}): TodoList {
  const days = Math.min(90, Math.max(1, Math.trunc(input.days ?? 14)));
  const since = new Date((input.now ?? new Date()).getTime() - days * 86_400_000).toISOString();
  const open = db.sqlite.query<Row, []>(`select id, title, summary, status, schema_item_json, created_at, updated_at
    from attention_inbox_items where kind='todo' and status='new' order by created_at desc, id desc limit ${OPEN_LIMIT}`).all();
  const closed = db.sqlite.query<Row, [string]>(`select id, title, summary, status, schema_item_json, created_at, updated_at
    from attention_inbox_items where kind='todo' and status in ('actioned', 'ignored') and updated_at >= ?
    order by updated_at desc, id desc limit ${CLOSED_LIMIT}`).all(since);
  return { open: open.map(row => view(db, row)), closed: closed.map(row => view(db, row)), closed_days: days };
}

/** 开着的待办数：和 listTodos 的 open 同一口径（含「先不做」记下的、点了稍后的）。 */
export function countOpenTodos(db: RunnerDatabase): number {
  return db.sqlite.query<{ n: number }, []>("select count(*) as n from attention_inbox_items where kind='todo' and status='new'").get()?.n ?? 0;
}

export function getTodo(db: RunnerDatabase, id: number): TodoView | null {
  const row = db.sqlite.query<Row, [number]>(`select id, title, summary, status, schema_item_json, created_at, updated_at
    from attention_inbox_items where kind='todo' and id=?`).get(id);
  return row ? view(db, row) : null;
}

/** 你点「完成」/「忽略」。 */
export function closeTodo(db: RunnerDatabase, id: number, status: "actioned" | "ignored", actor: string, now = new Date()): TodoView {
  const item = getAttentionInboxItem(db, id);
  if (!item || item.kind !== "todo") throw new TodoError(404, "todo not found");
  if (item.status !== "new") throw new TodoError(409, "todo already handled");
  db.transaction(() => {
    updateAttentionInboxItemStatus(db, id, status, now);
    createPiActionEvent(db, {
      action_id: `attention_inbox_item:${id}`, actor,
      event_type: status === "actioned" ? "inbox.todo_completed" : "inbox.todo_dismissed",
      decision: status === "actioned" ? "complete" : "dismiss",
      reason: status === "actioned" ? "user completed the todo" : "user dismissed the todo",
      payload_json: JSON.stringify({ attention_item_id: id })
    });
  }).immediate();
  return getTodo(db, id)!;
}

/** 关掉的待办重新打开：回到 new，卡片重新出现在 App 动态（清掉「稍后」）；「先不做」的只回到待办列表。 */
export function reopenTodo(db: RunnerDatabase, id: number, actor: string, now = new Date()): TodoView {
  const item = getAttentionInboxItem(db, id);
  if (!item || item.kind !== "todo") throw new TodoError(404, bt("b.pi.inbox.todos.1"));
  if (item.status === "new") throw new TodoError(409, bt("b.pi.inbox.todos.2"));
  if (item.status !== "actioned" && item.status !== "ignored") throw new TodoError(409, bt("b.pi.inbox.todos.3"));
  db.transaction(() => {
    updateAttentionInboxItemStatus(db, id, "new", now);
    db.sqlite.run("delete from app_card_state where id=?", [`todo:${id}`]);
    createPiActionEvent(db, {
      action_id: `attention_inbox_item:${id}`, actor, event_type: TODO_REOPENED_EVENT, decision: "reopen",
      reason: "user reopened the todo", payload_json: JSON.stringify({ attention_item_id: id, previous_status: item.status })
    });
  }).immediate();
  return getTodo(db, id)!;
}

/**
 * 「记成待办」：用户关掉一条提案（提醒、任务、回复等）时说这件事只要记成待办，就真的建一条待办。
 * 同一个提案只建一次。返回待办 id；提案没有可用标题时返回 0。
 */
export function createTodoFromProposal(db: RunnerDatabase, proposal: ActionProposalRecord, actor: string, now = new Date()): number {
  const existing = db.sqlite.query<{ id: number }, [string]>(
    "select id from attention_inbox_items where kind='todo' and json_extract(schema_item_json, '$.from_proposal_id')=?"
  ).get(proposal.id);
  if (existing) return existing.id;
  const payload = proposal.actions[0]?.payload ?? {};
  const title = redactSensitiveText(cleanString(payload.title) || cleanString(proposal.summary)).slice(0, 200);
  if (!title) return 0;
  const decision = getInboxDecisionByProposal(db, proposal.id);
  const chat = (decision ? getInboxChat(db, decision.inbox_chat_id) : null) ?? proposalChat(db, proposal);
  const source = chat?.source || "inbox";
  const evidence = proposal.evidence_refs.length ? proposal.evidence_refs : [`action_proposal:${proposal.id}`];
  // 沿用分拣那次的上下文包；没有时用提案引用的原消息新建一个。都没有就无从追溯，不建。
  const triageBundle = decision ? db.sqlite.query<{ bundle_id: number }, [number]>(
    "select bundle_id from inbox_triage_runs where id=?").get(decision.triage_run_id)?.bundle_id ?? 0 : 0;
  const eventRefs = evidence.map(ref => /^external_event:(\d+)$/.exec(ref)?.[1]).filter(Boolean).map(Number);
  if (triageBundle <= 0 && eventRefs.length === 0) return 0;
  const bundleId = triageBundle > 0 ? triageBundle : createContextBundle(db, {
    source, created_by: "user", reason: "inbox_todo_from_proposal", trigger: "manual", event_refs: eventRefs,
    window: { from: now.toISOString(), to: now.toISOString() }, source_query: { proposal_id: proposal.id }
  }, now).id;
  const run = createIntakeRun(db, { bundle_id: bundleId, skill_id: TODO_SKILL_ID, status: "succeeded", input_summary: { proposal_id: proposal.id } }, now);
  const item = createAttentionInboxItem(db, {
    kind: "todo", source, bundle_id: bundleId, intake_run_id: run.id, title,
    summary: redactSensitiveText(cleanString(proposal.summary) || title),
    primary_intent: "todo", suggested_actions: ["todo"], confidence: 1, evidence_refs: evidence,
    schema_item: {
      ...(chat ? { inbox_chat_id: chat.id } : {}),
      ...(decision ? { inbox_triage_run_id: decision.triage_run_id } : {}),
      due_at: cleanString(payload.due_at), from_proposal_id: proposal.id
    }
  }, now);
  createPiActionEvent(db, {
    action_id: `attention_inbox_item:${item.id}`, actor, event_type: TODO_FROM_PROPOSAL_EVENT, decision: "create",
    reason: "user said this should just be a todo", payload_json: JSON.stringify({ attention_item_id: item.id, proposal_id: proposal.id })
  });
  return item.id;
}

export class TodoError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function view(db: RunnerDatabase, row: Row): TodoView {
  const schema = parseObject(row.schema_item_json);
  const chatId = Number(schema.inbox_chat_id ?? 0);
  const chat = Number.isSafeInteger(chatId) && chatId > 0 ? getInboxChat(db, chatId) : null;
  const open = row.status === "new";
  const closure = open ? null : closureOf(db, row.id);
  return {
    id: row.id, title: row.title, summary: row.summary,
    status: open ? "open" : row.status === "ignored" ? "dismissed" : "done",
    created_at: row.created_at, closed_at: open ? null : row.updated_at,
    closed_by: closure?.by ?? "", closed_why: closure?.why ?? "",
    due_at: cleanString(schema.due_at),
    chat: chat ? { id: chat.id, label: chat.label || chat.chat_key, source: chat.source } : null
  };
}

/** 最近一次关闭是谁做的：你点的（todo_completed / dismissed / 提案转来的）还是玄武因为回复关的（items_closed，没撤销）。 */
function closureOf(db: RunnerDatabase, id: number): { by: TodoClosedBy; why: string } {
  const user = db.sqlite.query<{ id: number }, [string]>(`select id from pi_action_events where action_id=?
    and event_type in ('inbox.todo_completed', 'inbox.todo_dismissed') order by id desc limit 1`).get(`attention_inbox_item:${id}`);
  const auto = db.sqlite.query<{ id: number; payload_json: string }, [string, string, string]>(`select c.id, c.payload_json from pi_action_events c
    where c.event_type=? and c.payload_json like ?
      and not exists (select 1 from pi_action_events r where r.action_id=c.action_id and r.event_type=?)
    order by c.id desc limit 1`).get(ITEMS_CLOSED_EVENT, `%"ref":"todo:${id}"%`, ITEMS_REOPENED_EVENT);
  if (auto && (!user || auto.id > user.id)) {
    const record = parseObject(auto.payload_json);
    return { by: record.by === "tell" ? "tell" : "reply", why: cleanString(record.why) };
  }
  return { by: user ? "you" : "", why: "" };
}

function parseObject(text: string): Record<string, unknown> {
  try {
    const value = JSON.parse(text || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}
