import type { Store } from "../db.ts";
import { printOf } from "../gateRows.ts";
import { subjectVersion } from "../subjects.ts";
import type { Turn } from "../turn.ts";

/** 回合重启后可能多带或少带信。保留原批次键兼容旧库，并为具体来信各记一次。 */
export function todoIntent(store: Store, turn: Turn, kind: string, args: Record<string, unknown>) {
  const ids = turn.mails.map(one => one.id).sort((a, b) => a - b);
  const request = printOf(kind, args);
  const key = (batch: number[]) => subjectVersion([turn.from, batch, request]);
  const keys = new Set(ids.length ? [key(ids), ...ids.map(id => key([id]))] : []);
  let prior: number | undefined;
  for (const intent of keys) {
    const row = store.get<{ todo: number }>("select todo from todo_intents where intent=?", intent);
    if (row) { prior = row.todo; break; }
  }
  return {
    prior,
    remember(todo: number) {
      for (const intent of keys) store.run("insert into todo_intents values (?,?)", intent, todo);
    },
  };
}

export function migrateTodos(store: Store, now: number): void {
  store.tx(() => {
    const add = (table: "todos" | "alarms", name: string, sql: string) => {
      if (store.get("select 1 from pragma_table_info(?) where name=?", table, name)) return false;
      store.run(`alter table ${table} add column ${name} ${sql}`);
      return true;
    };
    for (const [name, value] of Object.entries({
      rev: "integer not null default 1", version: "integer not null default 1", who: "text not null default 'agent'",
      day: "text", day_end: "text", remind_at: "integer", repeat_rule: "text", repeat_anchor: "text",
      remind_local: "text", remind_zone: "text", nudge_day: "text", owner_step: "text", owner_step_at: "integer",
      report_by: "integer", reported_at: "integer", finish_when: "text",
      question_rev: "integer not null default 0", question_choices: "text not null default '[]'",
      session_task: "text", takeover_key: "text",
      watch_mode: "text", watch_rule: "text", period_key: "text",
    })) add("todos", name, value);
    const migrate = add("alarms", "purpose", "text");
    add("alarms", "todo_rev", "integer");
    if (migrate) {
      const olds = store.all<{ id: number; todo: number | null; rev: number | null; state: string }>(
        `select a.id, a.todo, t.rev, a.state from alarms a left join todos t on t.id=a.todo and t.state='open' and t.next_at=a.at
         where a.from_todo=1 and a.say is null and a.state in ('set','paused') order by a.todo, case a.state when 'paused' then 0 else 1 end, a.id`);
      const bound = new Set<number>();
      for (const alarm of olds) {
        const { id, todo, rev } = alarm;
        if (todo === null || rev === null) {
          store.run("update alarms set purpose='legacy',state='paused' where id=?", id);
          store.insert("journal", { kind: "mark", at: now, text: `旧闹钟 R${id} 等核对` });
        } else if (bound.has(todo)) {
          store.run("update alarms set state='void' where id=?", id);
          store.insert("journal", { kind: "mark", at: now, text: `旧待办 T${todo} 的重复闹钟 R${id} 已作废` });
        } else {
          bound.add(todo);
          store.run("update alarms set purpose='check',todo_rev=? where id=?", rev, id);
        }
      }
    }
    store.sqlite.run(`
      create index if not exists todo_who_day on todos(who,state,day);
      create unique index if not exists todo_open_takeover on todos(takeover_key) where state='open' and takeover_key is not null;
      create unique index if not exists alarms_todo_purpose on alarms(todo,purpose)
        where todo is not null and purpose in ('check','remind','report') and state in ('set','paused');
      create table if not exists todo_periods (todo_id integer not null, rev integer not null, day text not null, completed_at integer not null,
        primary key(todo_id,rev));
      create table if not exists todo_intents (intent text primary key, todo integer not null);
      create table if not exists snoozes (subject_key text primary key, basis text not null, until_at integer, version integer not null default 1);
      create index if not exists snoozes_until on snoozes(until_at);
    `);
  });
}
