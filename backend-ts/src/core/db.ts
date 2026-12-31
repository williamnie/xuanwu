import { Database, type SQLQueryBindings } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createCommitmentStore } from "./perception/commitments/index.ts";
import { createKnowledgeStore } from "./knowledge/store.ts";
import { createMatterStore } from "./matters/store.ts";

/** 时间都是毫秒。流水只能追加，由触发器保证。 */
const SCHEMA = `
create table if not exists inbox (
  id integer primary key autoincrement,
  who text not null,              -- owner 主人 | other 别人 | ai 别的 AI | self 闹钟和巡视 | result 活和动作的结果 | feed 日历这类系统送来的变化
  name text not null,             -- 程序核实过的名字
  channel text not null,          -- 从哪个入口或渠道来
  sender text,                    -- 渠道和稳定账号，没核实的不填
  said_at integer not null,
  received_at integer not null,
  body text not null,
  files text not null default '[]', -- 主人发来的图片和文件
  note text,                      -- 程序加的说明，例如原定几点、是哪件待办
  todo integer,
  follows_up integer not null default 0,
  key text unique,                -- 平台消息编号，同一封不收两遍
  state text not null default 'new', -- sorting 等着分拣 | oversize 暂等换模型 | scheduled 到 said_at 再复查看板 | new | taken | done
  read_at integer,                -- 模型真正看到的时间
  tries integer not null default 0,
  done_at integer,
  route text, why text            -- 分拣送去了哪、为什么：wake | report | reported | keep
);
create table if not exists conversation (
  id integer primary key autoincrement,
  at integer not null, how text not null, channel text not null, text text not null,
  turn integer, did text not null default '[]', files text not null default '[]',
  held integer not null default 0 -- 1 等早晚汇报；2 旧看板稿已转成复查，不再显示
);
create table if not exists todos (
  id integer primary key autoincrement,
  title text not null, want text not null,
  words text not null default '[]', -- 主人原话，每次改口都接在后面
  by_owner integer not null, by_name text not null,
  known text not null default '',
  next_kind text, next_text text, next_at integer, look_first text not null default '',
  state text not null default 'open', -- open | stopped | done
  created_at integer not null, updated_at integer not null
);
create table if not exists jobs (
  id integer primary key autoincrement,
  todo integer, kind text not null, task text not null, by_owner integer not null,
  state text not null default 'running', -- running | done | failed | stopped | deferred
  progress text not null default '', result text not null default '',
  started_at integer not null, ended_at integer
);
create table if not exists alarms (
  id integer primary key autoincrement,
  at integer not null, why text not null, say text, repeat text, -- daily | weekly | monthly | 五段 cron
  todo integer, from_todo integer not null default 0, by_owner integer not null,
  state text not null default 'set', -- set | paused | fired | void
  day integer                     -- 每月几号，短的月份过了还回到这天
);
create table if not exists grants (
  id integer primary key autoincrement,
  kind text not null,             -- once 当场要做的 | later 先定好的 | standing 长期授权 | ban 禁止项
  action text not null, args text not null default '{}', print text not null default '',
  state text not null,            -- once/later: waiting card counting started done failed unclear void late；standing/ban: card on paused off
  cause text not null default '{}', todo integer,
  spec text not null default '{}', root integer,
  asked text,                     -- 核对那句话的结果 yes | no，空着是还没回
  shown_at integer, due_at integer, latest_at integer,
  held integer not null default 0, note text not null default '',
  created_at integer not null, updated_at integer not null
);
create table if not exists journal (
  id integer primary key autoincrement,
  at integer not null, kind text not null, -- turn | did | start | receipt | unclear | stop | usage
  turn integer, action integer, grant_root integer, amount real,
  status text, text text not null default ''
);
-- call 行记录开始时间、名称和参数。大段返回值单放，普通流水和状态推送不携带正文。
create table if not exists tool_results (
  call_id integer primary key, status text not null, duration_ms integer, result text,
  action_id integer, job text, images integer
);
create index if not exists journal_calls on journal(turn,id) where kind='call';
create table if not exists memory (
  id integer primary key autoincrement,
  kind text not null,             -- habits 习惯页 | owner 关于主人的一小页 | fact 其他
  text text not null, source text not null, at integer not null
);
create index if not exists conversation_visible on conversation(at, id) where held=0;
create index if not exists conversation_held_turn on conversation(turn) where held<>0;
create index if not exists inbox_state on inbox(state, id);
create index if not exists journal_action on journal(action);
create index if not exists journal_grant on journal(grant_root, at);
create index if not exists journal_mark on journal(text) where kind='mark';
create trigger if not exists journal_no_update before update on journal begin select raise(abort, '流水只增不改'); end;
create trigger if not exists journal_no_delete before delete on journal begin select raise(abort, '流水只增不改'); end;
`;

export type Row = Record<string, any>;

/** 进程活着就一直占着这把锁，退出（包括崩溃）时由系统放开。 */
export function exclusive(file: string): Database {
  const lock = new Database(file, { create: true });
  try {
    lock.run("pragma busy_timeout=0");
    lock.run("pragma locking_mode=exclusive");
    lock.run("begin exclusive");
    return lock;
  } catch {
    lock.close();
    throw new Error("已经有一个玄武在用这个库了");
  }
}

export class Store {
  readonly sqlite: Database;
  private readonly lock: Database;

  constructor(readonly path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.lock = exclusive(`${path}.lock`);
    this.sqlite = new Database(path, { create: true });
    this.sqlite.run("pragma journal_mode=wal");
    this.sqlite.run("pragma synchronous=full");
    this.sqlite.run(SCHEMA);
    // 早先建的库没有这几列，补上。
    for (const [table, column, type] of [["inbox", "sender", "text"], ["inbox", "owner_device", "text"], ["inbox", "files", "text not null default '[]'"], ["conversation", "files", "text not null default '[]'"], ["inbox", "route", "text"], ["inbox", "why", "text"], ["alarms", "day", "integer"]]) if (!this.get("select 1 from pragma_table_info(?) where name=?", table, column)) this.sqlite.run(`alter table ${table} add column ${column} ${type}`);
    try { createMatterStore(this); createKnowledgeStore(this); createCommitmentStore(this); }
    catch (error) { this.close(); throw error; }
  }

  all<T extends Row = Row>(sql: string, ...args: SQLQueryBindings[]): T[] { return this.sqlite.query(sql).all(...args) as T[]; }
  get<T extends Row = Row>(sql: string, ...args: SQLQueryBindings[]): T | undefined { return (this.sqlite.query(sql).get(...args) as T | null) ?? undefined; }
  run(sql: string, ...args: SQLQueryBindings[]): number { return this.sqlite.query(sql).run(...args).changes; }

  insert(table: string, values: Record<string, SQLQueryBindings | undefined>): number {
    const entries = Object.entries(values).filter((entry): entry is [string, SQLQueryBindings] => entry[1] !== undefined);
    const sql = `insert into ${table} (${entries.map(([key]) => key).join(",")}) values (${entries.map(() => "?").join(",")})`;
    return Number(this.sqlite.query(sql).run(...entries.map(([, value]) => value)).lastInsertRowid);
  }

  /** 短事务。写锁一开始就拿，不等到一半才发现冲突。 */
  tx<T>(work: () => T): T { return this.sqlite.inTransaction ? work() : this.sqlite.transaction(work).immediate(); }

  close(): void {
    this.sqlite.close();
    this.lock.close();
  }
}
