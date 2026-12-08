import type { SqlMigration } from "../migrations.ts";

export const memoryReviewSourcesMigration: SqlMigration = {
  id: "152_memory_review_sources",
  sql: `
create table pi_memory_owner_turns (
  id text primary key,
  project_id text not null,
  owner_text text not null,
  reply_summary text not null,
  created_at text not null
);
create index pi_memory_owner_turns_created on pi_memory_owner_turns(created_at);
create table pi_memory_project_reviews (
  project_id text primary key references projects(id) on delete cascade,
  queued_at text not null,
  completed_at text not null default ''
);
`
};
