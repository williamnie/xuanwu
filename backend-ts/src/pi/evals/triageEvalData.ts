/**
 * 分拣评测的数据（ADR-XW-0103 第 10 节）：把从 hub 只读拉下来的快照放进真实表结构的本地库，
 * 再按每条用例当时的时间裁掉之后才有的东西，用正式的 `buildTriageContext` 重建上下文。
 *
 * 时间必须裁：某条消息之后才学到的记忆、才出的结论留在库里，等于把答案告诉模型。
 * 还原不了的：引用消息（接口不给原始字段）、当时的「你最近自己在做的」、项目名片。结果只用来比较改动前后，不当线上准确率。
 */
import type { SQLQueryBindings } from "bun:sqlite";
import type { RunnerDatabase } from "../../db/database.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { listInboxChatMessages } from "../../db/repositories/inbox/inboxEvents.ts";
import { skillTriggerMatches } from "../../skills/business/skillGrants.ts";
import { buildTriageContext, type TriageSelfProfile } from "../inbox/triageContext.ts";
import { skillsBlockText } from "../inbox/triageContextParts.ts";

type Row = Record<string, unknown>;
export type TriageSnapshot = {
  pulled_at: string;
  chats: Row[]; messages: Array<Row & { inbox_chat_id: number }>; decisions: Row[]; proposals: Row[];
  projects: Row[]; memories: Row[]; autonomy_rules: Row[]; issues: Row[];
  skills: Array<{ id: string; granted_at: string; params: never; trigger: never }>;
  rules: string; self?: TriageSelfProfile; time_zone?: string;
  /** `triage-eval.ts precedents` 生成；settled_at 是最后一条依据的时间，不是生成时间 */
  precedents?: Row[];
  runs: Array<{ id: number; chat_id: number; created_at: string; event_ids: number[]; conclusions: string[]; model: string }>;
};

export function importTriageSnapshot(db: RunnerDatabase, snapshot: TriageSnapshot): void {
  db.sqlite.run("pragma foreign_keys = off");
  db.transaction(() => {
    insert(db, "projects", snapshot.projects);
    insert(db, "inbox_chats", snapshot.chats);
    insert(db, "external_events", snapshot.messages.map((row) => ({
      ...row, source: chatSource(snapshot, row.inbox_chat_id), external_id: `eval-${row.id}`, dedupe_key: `eval-${row.id}`,
      event_type: "message", received_at: row.occurred_at
    })));
    insert(db, "inbox_decisions", snapshot.decisions.map((row) => ({
      ...row, event_ids_json: JSON.stringify(row.event_ids ?? []), memory_ids_json: JSON.stringify(row.memory_ids ?? [])
    })));
    insert(db, "pi_action_proposals", snapshot.proposals);
    insert(db, "pi_memory_items", snapshot.memories);
    insert(db, "pi_autonomy_rules", snapshot.autonomy_rules);
    insert(db, "issues", snapshot.issues);
    insert(db, "handling_cases", snapshot.precedents ?? []);
  })();
}

/** 回到 `at` 那一刻：之后才有的消息、结论、记忆删掉；之后才确认的记忆退回推断；之后才决定的提案退回待定。 */
export function cutTriageDatabase(db: RunnerDatabase, at: string, lastEventId: number): void {
  db.transaction(() => {
    // 消息时间来自对方平台，会比本机快十几秒：这一段里的消息（id 不大于段内最后一条）一律留下。
    db.sqlite.run("delete from external_events where id>? and julianday(occurred_at) > julianday(?)", [lastEventId, at]);
    for (const [table, column] of [["inbox_decisions", "created_at"], ["pi_action_proposals", "created_at"],
      ["pi_memory_items", "created_at"], ["issues", "created_at"], ["handling_cases", "settled_at"]] as const) {
      db.sqlite.run(`delete from ${table} where julianday(${column}) > julianday(?)`, [at]);
    }
    db.sqlite.run("update pi_memory_items set authority='source_inferred' where authority='user_explicit' and authorized_at<>'' and julianday(authorized_at) > julianday(?)", [at]);
    db.sqlite.run("update pi_action_proposals set status='proposed', resolution='', decision_reason='', decided_by='' where julianday(updated_at) > julianday(?)", [at]);
    // 放权规则没有历史，只保留当时已经有的。
    db.sqlite.run("update pi_autonomy_rules set mode='ask' where julianday(updated_at) > julianday(?)", [at]);
  })();
}

/** 在已经裁好的库上，为一次历史分拣重建用户消息正文。 */
export function rebuildTriagePrompt(
  db: RunnerDatabase, snapshot: TriageSnapshot, run: { chat_id: number; created_at: string; event_ids: number[] }, options: { showPrecedents?: boolean } = {}
): string {
  const chat = getInboxChat(db, run.chat_id);
  if (!chat) throw new Error(`chat ${run.chat_id} is not in the snapshot`);
  const first = Math.min(...run.event_ids);
  const events = listInboxChatMessages(db, chat.id, { afterId: first - 1, limit: 200 });
  const context = buildTriageContext(db, {
    chat, events, pendingEventIds: run.event_ids
  }, { now: new Date(run.created_at), rules: snapshot.rules, self: snapshot.self, timeZone: snapshot.time_zone, showPrecedents: options.showPrecedents ?? false });
  const senders = [...new Set(context.segment.filter((item) => item.to_triage).map((item) => item.sender_key).filter(Boolean))];
  const skills = skillsBlockText(snapshot.skills.filter((skill) => skill.granted_at <= run.created_at
    && skillTriggerMatches({ trigger: skill.trigger } as never, { source: chat.source, chat_id: chat.id, sender_keys: senders })));
  return skills ? context.text.replace(context.blocks.memory, () => `${skills}\n\n${context.blocks.memory}`) : context.text;
}

function chatSource(snapshot: TriageSnapshot, chatId: number): string {
  return String(snapshot.chats.find((chat) => chat.id === chatId)?.source ?? "eval");
}

/** 只写表里有的列；对象和数组存成 JSON，布尔存成 0/1。 */
function insert(db: RunnerDatabase, table: string, rows: Row[]): void {
  const columns = new Set(db.sqlite.query<{ name: string }, [string]>("select name from pragma_table_info(?)").all(table).map((row) => row.name));
  for (const row of rows) {
    const keys = Object.keys(row).filter((key) => columns.has(key) && row[key] !== null && row[key] !== undefined);
    db.sqlite.run(`insert or replace into ${table} (${keys.map((key) => `"${key}"`).join(",")}) values (${keys.map(() => "?").join(",")})`,
      keys.map((key) => cell(row[key])));
  }
}

function cell(value: unknown): SQLQueryBindings {
  if (typeof value === "boolean") return value ? 1 : 0;
  return value !== null && typeof value === "object" ? JSON.stringify(value) : value as SQLQueryBindings;
}
