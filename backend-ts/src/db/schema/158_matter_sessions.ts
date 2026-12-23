import type { SqlMigration } from "../migrations.ts";

/**
 * ADR-XW-0104：一件事一段会话。
 * - matter_sessions：这件事的 Pi 会话文件，以及会话已经看过哪些事件（等批准时事件保持待决，但不重复喂给模型）。
 * - pi_action_returns：等主人批准的动作有了结果后，是否已经送回发起它的那段会话。迁移时把历史动作都记成已送回。
 */
export const matterSessionsMigration: SqlMigration = {
  id: "158_matter_sessions",
  sql: `
create table matter_sessions (
  matter_id integer primary key references matters(id),
  session_file text not null default '',
  seen_event_id integer not null default 0,
  created_at text not null,
  updated_at text not null
);
create table pi_action_returns (
  action_id text primary key,
  conversation_id text not null,
  returned_at text not null
);
insert into pi_action_returns (action_id, conversation_id, returned_at)
  select id, conversation_id, updated_at from pi_actions
  where gate_decision in ('ask', 'snooze') and status in ('completed', 'failed', 'rejected', 'changes_requested');
`
};
