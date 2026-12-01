/**
 * 简报"同事那边"：窗口内分拣从同事消息里记下的事，按人（或会话）归纳。
 *
 * 只取 `source_type = inbox_triage` 的记忆——从各机器导入的智能体记忆（agent_memory_import）是 agent 的工作笔记，
 * 不是用户这一天的事，不进简报。记忆确认在记忆页做，简报不再列待确认的记忆。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { bt } from "../../i18n/text.ts";

const PEOPLE_LIMIT = 8;
const UPDATES_PER_PERSON = 3;
const ROW_LIMIT = 60;
const CONTENT_MAX = 160;

export type BriefPersonUpdates = { who: string; updates: string[] };

export function peopleUpdates(db: RunnerDatabase, from: string, to: string): BriefPersonUpdates[] {
  const rows = db.sqlite.query<{ content: string; scope: string; scope_id: string }, [string, string]>(`
    select content, scope, scope_id from pi_memory_items
    where source_type='inbox_triage' and authority='source_inferred' and disabled=0
      and julianday(created_at) > julianday(?) and julianday(created_at) <= julianday(?)
    order by created_at desc, rowid desc limit ${ROW_LIMIT}`).all(from, to).reverse();
  const groups = new Map<string, string[]>();
  for (const row of rows) {
    const who = aboutLabel(db, row.scope, row.scope_id) || bt("b.pi.briefs.briefPeople.1");
    const list = groups.get(who) ?? [];
    if (!groups.has(who)) {
      if (groups.size >= PEOPLE_LIMIT) continue;
      groups.set(who, list);
    }
    if (list.length < UPDATES_PER_PERSON) list.push(oneLine(row.content));
  }
  return [...groups].map(([who, updates]) => ({ who, updates }));
}

function oneLine(value: string): string {
  const clean = redactSensitiveText(value).replace(/\s+/g, " ").trim();
  return clean.length > CONTENT_MAX ? `${clean.slice(0, CONTENT_MAX - 1)}…` : clean;
}

function aboutLabel(db: RunnerDatabase, scope: string, scopeId: string): string {
  if (scope === "person") {
    const [source, ...rest] = scopeId.split(":");
    const name = db.sqlite.query<{ display_name: string }, [string, string]>(
      "select display_name from inbox_people where source=? and person_key=?"
    ).get(source ?? "", rest.join(":"))?.display_name;
    return name || rest.join(":");
  }
  if (scope === "project") return db.sqlite.query<{ name: string }, [string]>("select name from projects where id=?").get(scopeId)?.name || scopeId;
  if (scope === "inbox_chat") return db.sqlite.query<{ label: string }, [number]>("select label from inbox_chats where id=?").get(Number(scopeId))?.label || "";
  return "";
}
