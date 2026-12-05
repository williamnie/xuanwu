import type { SqlMigration } from "../migrations.ts";

/**
 * v0.4.0 M2.4：行为反馈三分法记录表。
 *
 * - handled_elsewhere（weight=0, xuanwu_slow=1）：小北已在别处处理，自动关卡片并记为「玄武慢了」，绝不当负反馈；
 * - silent_ignore（weight=0.2）：真的没有后续的忽略，仅作弱参考；
 * - explicit_preference（weight=1.0）：显式改稿或纠正，强偏好并沉淀写入个人/会话记忆。
 */
export const behaviorFeedbackMigration: SqlMigration = {
  id: "151_behavior_feedback",
  sql: `
create table if not exists pi_behavior_feedback (
  id integer primary key autoincrement,
  category text not null check (category in ('handled_elsewhere', 'silent_ignore', 'explicit_preference')),
  signal_kind text not null,
  subject_ref text not null,
  inbox_chat_id integer not null default 0,
  project_id text not null default '',
  actor text not null default '',
  weight real not null default 0,
  xuanwu_slow integer not null default 0,
  lag_ms integer,
  summary text not null default '',
  detail_json text not null default '{}',
  memory_id text not null default '',
  dedupe_key text not null unique,
  created_at text not null
);

create index if not exists idx_pi_behavior_feedback_category_time
  on pi_behavior_feedback(category, created_at desc);

create index if not exists idx_pi_behavior_feedback_chat
  on pi_behavior_feedback(inbox_chat_id, created_at desc);

create index if not exists idx_pi_behavior_feedback_subject
  on pi_behavior_feedback(subject_ref, id desc);
`
};
