/**
 * 早报里的"这段时间我新记住的"（docs/design/personal-agent-experience.md 5.2）：窗口内从消息里推断、你还没确认的记忆。
 * 你在早报里回"都对"或指出哪条不对；待我处理里不再单放一张记忆卡。
 */
import type { RunnerDatabase } from "../../db/database.ts";

const RECENT_LIMIT = 8;

export type BriefMemory = { id: string; content: string; about: string };

export function newMemoryFacts(db: RunnerDatabase, from: string, to: string): BriefMemory[] {
  const rows = db.sqlite.query<{ id: string; content: string; scope: string; scope_id: string; citation_label: string; source_type: string }, [string, string]>(`
    select id, content, scope, scope_id, citation_label, source_type from pi_memory_items
    where authority='source_inferred' and disabled=0 and authorized_by=''
      and julianday(created_at) > julianday(?) and julianday(created_at) <= julianday(?)
    order by created_at desc limit ${RECENT_LIMIT}`).all(from, to);
  return rows.map((row) => ({ id: row.id, content: row.content.slice(0, 200), about: row.source_type === "agent_memory_import" ? row.citation_label : aboutLabel(db, row.scope, row.scope_id) }));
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
