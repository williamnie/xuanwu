import type { SqlMigration } from "../migrations.ts";

/**
 * R2：玄武的账本。各条流水线（分拣、放权、恢复、验收、简报、提醒、记忆、用户点卡片）做过的事各写一行，
 * 给对话里的玄武看全局。只是流水，不是事实来源：任何执行都必须读权威表。
 */
export const piBrainEventsMigration: SqlMigration = {
  id: "122_pi_brain_events",
  sql: `
create table if not exists pi_brain_events (
  id integer primary key autoincrement,
  origin text not null,
  kind text not null,
  subject_ref text not null default '',
  project_id text not null default '',
  title text not null default '',
  importance text not null default 'info',
  detail_json text not null default '{}',
  created_at text not null
);
create index if not exists idx_pi_brain_events_created on pi_brain_events(created_at, id);
create index if not exists idx_pi_brain_events_subject on pi_brain_events(subject_ref, id);
`
};
