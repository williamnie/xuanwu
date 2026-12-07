/**
 * 同话题待办升级去重：
 * 当会话里刚建过一条 `todo`（例如对方先说「明早对下看看能不能加个页面」），
 * 随后用户回复并由对方确认直接动手做、分拣升级为 `triage_issue` 或 `run_skill` 时，
 * 自动关闭过时的旧 `todo`，避免同一件事在 App 信息流里同时挂着「待办卡 + 任务卡」两张卡片。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { updateAttentionInboxItemStatus } from "../../db/repositories/intakeRuns.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { matterForEntity, resolveMatterId } from "../matters/matterStore.ts";
import { ownWords } from "../matters/matterTriage.ts";

export const TODO_UPGRADE_ACTOR = "inbox_triage_upgrade";
export const TODO_UPGRADE_REASON = "superseded_by_task";

const UPGRADE_WINDOW_MS = 4 * 60 * 60 * 1000;
const RECENT_SAME_SENDER_WINDOW_MS = 15 * 60 * 1000;
const QUOTE = /\n?\s*> 引用 [^：\n]{1,60}：([\s\S]*)$/;
const QUOTE_PROBE = 20;

type OpenTodoRow = {
  id: number;
  title: string;
  evidence_refs_json: string;
  created_at: string;
};

type EventRow = {
  id: number;
  content: string;
  sender_key: string;
  is_self: number;
  occurred_at: string;
};

export function supersedeTodosOnTriageUpgrade(
  db: RunnerDatabase,
  input: {
    chatId: number;
    eventIds: number[];
    matterId: number | null;
    newConclusion: "triage_issue" | "run_skill";
    proposalId?: string;
    now?: Date;
  }
): number[] {
  const now = input.now ?? new Date();
  const since = new Date(now.getTime() - UPGRADE_WINDOW_MS).toISOString();
  const openTodos = db.sqlite.query<OpenTodoRow, [number, string]>(`
    select id, title, evidence_refs_json, created_at
    from attention_inbox_items
    where kind = 'todo'
      and status = 'new'
      and json_valid(schema_item_json)
      and cast(json_extract(schema_item_json, '$.inbox_chat_id') as integer) = ?
      and created_at >= ?
    order by id desc
    limit 20
  `).all(input.chatId, since);

  if (openTodos.length === 0) return [];

  const targetMatter = input.matterId ? resolveMatterId(db, input.matterId) : null;
  const newEvents = loadEvents(db, input.eventIds);
  const recentChatEvents = db.sqlite.query<EventRow, [number, string]>(`
    select id, content, sender_key, is_self, occurred_at
    from external_events
    where inbox_chat_id = ? and occurred_at >= ?
    order by id desc
    limit 40
  `).all(input.chatId, since);

  // 从新消息出发，沿着「> 引用」最多追 2 跳（例如：对方确认 -> 本人回复 -> 对方原始消息）。
  const reachableEventIds = collectQuoteChainIds(newEvents, recentChatEvents, 2);
  const newSenderKeys = new Set(newEvents.filter((e) => e.is_self === 0 && e.sender_key).map((e) => e.sender_key));
  const maxNewEventId = Math.max(0, ...input.eventIds);

  const superseded: number[] = [];
  for (const todo of openTodos) {
    const todoEventIds = parseEvidenceEventIds(todo.evidence_refs_json);
    if (todoEventIds.length === 0) continue;

    const todoEvents = loadEvents(db, todoEventIds);
    const sameMatter = targetMatter !== null && todoEventIds.some((eid) => {
      const mid = matterForEntity(db, "external_event", eid);
      return mid !== null && resolveMatterId(db, mid) === targetMatter;
    });

    const quoteLinked = todoEventIds.some((eid) => reachableEventIds.has(eid));

    // 15 分钟内同一人在同一会话续聊，且中间夹了本人回复，视为同一话题升级。
    const todoCreatedMs = Date.parse(todo.created_at);
    const recentSameThread =
      Number.isFinite(todoCreatedMs) &&
      now.getTime() - todoCreatedMs <= RECENT_SAME_SENDER_WINDOW_MS &&
      todoEvents.some((e) => e.sender_key && newSenderKeys.has(e.sender_key)) &&
      hasSelfMessageBetween(recentChatEvents, Math.max(...todoEventIds), maxNewEventId);

    if (!sameMatter && !quoteLinked && !recentSameThread) continue;

    updateAttentionInboxItemStatus(db, todo.id, "ignored", now);
    createPiActionEvent(db, {
      action_id: `todo:${todo.id}`,
      actor: TODO_UPGRADE_ACTOR,
      event_type: "inbox.todo_superseded_by_triage",
      decision: "dismiss",
      reason: TODO_UPGRADE_REASON,
      payload_json: JSON.stringify({
        attention_item_id: todo.id,
        inbox_chat_id: input.chatId,
        new_conclusion: input.newConclusion,
        proposal_id: input.proposalId ?? "",
        matched_by: sameMatter ? "matter" : quoteLinked ? "quote_chain" : "recent_same_thread"
      })
    }, now);
    superseded.push(todo.id);
  }
  return superseded;
}

function parseEvidenceEventIds(raw: string): number[] {
  try {
    const refs = JSON.parse(raw);
    if (!Array.isArray(refs)) return [];
    return refs
      .map((ref) => Number(/^external_event:(\d+)$/.exec(String(ref))?.[1] ?? 0))
      .filter((id) => id > 0);
  } catch {
    return [];
  }
}

function loadEvents(db: RunnerDatabase, ids: number[]): EventRow[] {
  if (ids.length === 0) return [];
  return db.sqlite.query<EventRow, number[]>(
    `select id, content, sender_key, is_self, occurred_at from external_events where id in (${ids.map(() => "?").join(",")})`
  ).all(...ids);
}

function extractQuoteProbe(content: string): string {
  const quoted = QUOTE.exec(content)?.[1]?.replace(/\s+/g, " ").trim() ?? "";
  if (quoted.length < 4) return "";
  return quoted.slice(0, QUOTE_PROBE);
}

function collectQuoteChainIds(seeds: EventRow[], pool: EventRow[], maxDepth: number): Set<number> {
  const visited = new Set<number>(seeds.map((e) => e.id));
  let frontier = [...seeds];
  for (let depth = 0; depth < maxDepth && frontier.length > 0; depth++) {
    const next: EventRow[] = [];
    for (const current of frontier) {
      const probe = extractQuoteProbe(current.content);
      if (!probe) continue;
      for (const candidate of pool) {
        if (candidate.id >= current.id || visited.has(candidate.id)) continue;
        const candidateText = ownWords(candidate.content).replace(/\s+/g, " ");
        if (candidateText.startsWith(probe) || candidateText.includes(probe)) {
          visited.add(candidate.id);
          next.push(candidate);
        }
      }
    }
    frontier = next;
  }
  return visited;
}

function hasSelfMessageBetween(pool: EventRow[], afterId: number, beforeId: number): boolean {
  return pool.some((e) => e.is_self === 1 && e.id > afterId && e.id < beforeId);
}
