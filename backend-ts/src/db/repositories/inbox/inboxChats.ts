import type { RunnerDatabase } from "../../database.ts";
import { cleanString } from "../../../util/values.ts";
import {
  inboxChatState, inboxChatType, inboxTierOverride,
  type InboxChatState, type InboxChatType, type InboxTierOverride
} from "./inboxTypes.ts";

export type InboxChatRecord = {
  id: number;
  source: string;
  chat_key: string;
  thread_key: string;
  chat_type: InboxChatType;
  label: string;
  reply_target: Record<string, unknown>;
  tier_override: InboxTierOverride;
  project_id: string;
  project_binding: string;
  state: InboxChatState;
  cursor_event_id: number;
  pending_since: string;
  last_event_at: string;
  last_self_at: string;
  due_at: string;
  attempts: number;
  last_error: string;
  created_at: string;
  updated_at: string;
};

export type InboxChatUpsert = {
  source: string;
  chat_key: string;
  thread_key?: string;
  chat_type?: InboxChatType;
  label?: string;
  /** 插件给的回复路由；null 表示本条没带，不覆盖已有值。 */
  reply_target?: Record<string, unknown> | null;
};

/** 会话活动字段；只写给出的列。 */
export type InboxChatActivityPatch = Partial<Pick<InboxChatRecord,
  "state" | "pending_since" | "last_event_at" | "last_self_at" | "due_at">>;

const COLUMNS = `id, source, chat_key, thread_key, chat_type, label, reply_target_json, tier_override, project_id,
  project_binding, state, cursor_event_id, pending_since, last_event_at, last_self_at, due_at, attempts,
  last_error, created_at, updated_at`;
const ACTIVITY_COLUMNS = ["state", "pending_since", "last_event_at", "last_self_at", "due_at"] as const;

/** 按 (source, chat_key, thread_key) 建立或刷新会话；label / reply_target 以插件最新给的为准。 */
export function upsertInboxChat(db: RunnerDatabase, input: InboxChatUpsert, timestamp = new Date()): InboxChatRecord {
  const source = cleanString(input.source);
  const chatKey = cleanString(input.chat_key);
  if (source === "" || chatKey === "") throw new Error("inbox chat requires source and chat_key");
  const threadKey = cleanString(input.thread_key);
  const replyTarget = input.reply_target && Object.keys(input.reply_target).length > 0
    ? JSON.stringify(input.reply_target) : "";
  const now = timestamp.toISOString();
  db.sqlite.run(
    `insert into inbox_chats (source, chat_key, thread_key, chat_type, label, reply_target_json, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?, ?, ?)
     on conflict(source, chat_key, thread_key) do update set
       chat_type=excluded.chat_type,
       label=case when excluded.label<>'' then excluded.label else inbox_chats.label end,
       reply_target_json=case when ?<>'' then excluded.reply_target_json else inbox_chats.reply_target_json end,
       updated_at=excluded.updated_at`,
    [source, chatKey, threadKey, inboxChatType(input.chat_type ?? "direct"), cleanString(input.label),
      replyTarget || "{}", now, now, replyTarget]
  );
  const saved = findInboxChat(db, source, chatKey, threadKey);
  if (!saved) throw new Error("inbox chat missing after write");
  return saved;
}

export function getInboxChat(db: RunnerDatabase, id: number): InboxChatRecord | null {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const row = db.sqlite.query<Record<string, unknown>, [number]>(`select ${COLUMNS} from inbox_chats where id=?`).get(id);
  return row ? mapInboxChat(row) : null;
}

export function findInboxChat(db: RunnerDatabase, source: string, chatKey: string, threadKey = ""): InboxChatRecord | null {
  const row = db.sqlite.query<Record<string, unknown>, [string, string, string]>(
    `select ${COLUMNS} from inbox_chats where source=? and chat_key=? and thread_key=?`
  ).get(cleanString(source), cleanString(chatKey), cleanString(threadKey));
  return row ? mapInboxChat(row) : null;
}

export function listInboxChats(db: RunnerDatabase, filter: { source?: string; state?: InboxChatState } = {}): InboxChatRecord[] {
  const where: string[] = [];
  const args: string[] = [];
  if (filter.source) { where.push("source=?"); args.push(cleanString(filter.source)); }
  if (filter.state) { where.push("state=?"); args.push(filter.state); }
  const clause = where.length ? ` where ${where.join(" and ")}` : "";
  return db.sqlite.query<Record<string, unknown>, string[]>(`select ${COLUMNS} from inbox_chats${clause} order by id`)
    .all(...args).map(mapInboxChat);
}

export function updateInboxChatActivity(
  db: RunnerDatabase, id: number, patch: InboxChatActivityPatch, timestamp = new Date()
): void {
  const sets: string[] = [];
  const args: string[] = [];
  for (const column of ACTIVITY_COLUMNS) {
    const value = patch[column];
    if (value === undefined) continue;
    sets.push(`${column}=?`);
    args.push(column === "state" ? inboxChatState(value) : cleanString(value));
  }
  if (sets.length === 0) return;
  db.sqlite.run(`update inbox_chats set ${sets.join(", ")}, updated_at=? where id=?`, [...args, timestamp.toISOString(), id]);
}

/** 会话档位的显式设置；只影响之后入库的消息（TD-1 3.2 不回溯）。 */
export function setInboxChatTier(db: RunnerDatabase, id: number, tier: InboxTierOverride, timestamp = new Date()): void {
  db.sqlite.run("update inbox_chats set tier_override=?, updated_at=? where id=?",
    [inboxTierOverride(tier), timestamp.toISOString(), id]);
}

function mapInboxChat(row: Record<string, unknown>): InboxChatRecord {
  return {
    id: Number(row.id),
    source: String(row.source ?? ""),
    chat_key: String(row.chat_key ?? ""),
    thread_key: String(row.thread_key ?? ""),
    chat_type: inboxChatType(row.chat_type),
    label: String(row.label ?? ""),
    reply_target: parseObject(row.reply_target_json),
    tier_override: safeTier(row.tier_override),
    project_id: String(row.project_id ?? ""),
    project_binding: String(row.project_binding ?? "none"),
    state: inboxChatState(row.state),
    cursor_event_id: Number(row.cursor_event_id ?? 0),
    pending_since: String(row.pending_since ?? ""),
    last_event_at: String(row.last_event_at ?? ""),
    last_self_at: String(row.last_self_at ?? ""),
    due_at: String(row.due_at ?? ""),
    attempts: Number(row.attempts ?? 0),
    last_error: String(row.last_error ?? ""),
    created_at: String(row.created_at ?? ""),
    updated_at: String(row.updated_at ?? "")
  };
}

/** 库里出现未知档位时按未设置处理，而不是让读取失败。 */
function safeTier(value: unknown): InboxTierOverride {
  try { return inboxTierOverride(value); } catch { return ""; }
}

function parseObject(value: unknown): Record<string, unknown> {
  try {
    const parsed = JSON.parse(String(value ?? "{}"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}
