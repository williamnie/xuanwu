import type { SqlMigration } from "../migrations.ts";

/**
 * v0.4.0 M1（docs/v0.4.0-m1-design.md D1）：Matter——小北的一件事。
 * 意图只增不改：发起人原话一旦写下，下游谁也改不了；小北的纠正以 owner_amendment 追加。
 */
export const mattersMigration: SqlMigration = {
  id: "149_matters",
  sql: `
create table matters (
  id integer primary key autoincrement,
  title text not null,
  project_id text not null default '',
  status text not null default 'open'
    check (status in ('open', 'in_progress', 'waiting_user', 'waiting_others', 'done', 'dropped')),
  origin_kind text not null,
  origin_ref text not null default '',
  redispatch_count integer not null default 0,
  merged_into integer not null default 0,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  closed_at text not null default ''
);
create index idx_matters_open on matters(status, updated_at desc) where merged_into = 0;

create table matter_intents (
  id integer primary key autoincrement,
  matter_id integer not null references matters(id),
  kind text not null check (kind in ('original', 'owner_amendment')),
  requester text not null,
  raw_quote text not null check (length(raw_quote) > 0),
  done_criteria_json text not null default '[]',
  source_ref text not null default '',
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
create index idx_matter_intents_matter on matter_intents(matter_id, id);
create trigger matter_intents_no_update before update on matter_intents
begin select raise(abort, 'matter intents are append-only'); end;
create trigger matter_intents_no_delete before delete on matter_intents
begin select raise(abort, 'matter intents are append-only'); end;

create table matter_links (
  id integer primary key autoincrement,
  matter_id integer not null references matters(id),
  entity_type text not null,
  entity_id text not null,
  role text not null check (role in ('origin', 'context', 'execution', 'draft', 'evidence')),
  stale_at text not null default '',
  stale_reason text not null default '',
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  unique (entity_type, entity_id)
);
create index idx_matter_links_matter on matter_links(matter_id, role);

create table matter_events (
  id integer primary key autoincrement,
  matter_id integer not null references matters(id),
  kind text not null,
  dedupe_key text not null unique,
  payload_json text not null default '{}',
  needs_decision integer not null default 0,
  decision_outcome text not null default 'pending' check (decision_outcome in ('pending', 'decided', 'fallback', 'none')),
  decided_at text not null default '',
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
create index idx_matter_events_pending on matter_events(id) where needs_decision = 1 and decision_outcome = 'pending';
create index idx_matter_events_matter on matter_events(matter_id, id);
`
};
