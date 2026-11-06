import type { SqlMigration } from "../migrations.ts";

/**
 * 圈子 · 人（docs/design/personal-agent-experience.md 10.5）：
 * - inbox_person_directory：来源平台通讯录查到的部门、职位、主管（person_key='__self__' 是用户本人），7 天刷新一次；
 * - inbox_person_topics：Pi 给常联系的人写的"最近在聊"（每条带会话和时间），有新消息且超过一天才重写。
 */
export const inboxPersonDirectoryMigration: SqlMigration = {
  id: "110_inbox_person_directory",
  sql: `
create table if not exists inbox_person_directory (
  source text not null,
  person_key text not null,
  user_id text not null default '',
  name text not null default '',
  title text not null default '',
  departments_json text not null default '[]',
  manager_user_id text not null default '',
  fetched_at text not null default '',
  error text not null default '',
  primary key (source, person_key)
);

create table if not exists inbox_person_topics (
  source text not null,
  person_key text not null,
  items_json text not null default '[]',
  last_event_id integer not null default 0,
  generated_at text not null default '',
  primary key (source, person_key)
);
`
};
