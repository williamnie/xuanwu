import type { SqlMigration } from "../migrations.ts";

export const appDevicesMigration: SqlMigration = {
  id: "112_app_devices",
  sql: `
create table app_devices (
  id text primary key,
  name text not null,
  token_hash text not null unique,
  created_at text not null,
  revoked_at text not null default ''
);
create table app_messages (
  id text primary key,
  role text not null,
  text text not null,
  created_at text not null
);
create table app_card_state (
  id text primary key,
  snoozed_until text not null default '',
  previous_body text,
  revised_by_user integer not null default 0,
  updated_at text not null
);
`
};
