import type { SqlMigration } from "../migrations.ts";
export const appPushMigration: SqlMigration = {
  id: "114_app_push",
  sql: `
alter table app_devices add column push_token text not null default '';
alter table app_devices add column online_until integer not null default 0;
create table app_push_cards (
  id text primary key, kind text not null, revision text not null,
  pending integer not null default 0, group_key text not null, urgent integer not null default 0
);
create table app_push_groups (id text primary key, last_sent integer not null);
create table app_push_deliveries (card_id text not null, device_id text not null, primary key(card_id,device_id));
create table app_push_audit (
  id integer primary key autoincrement, card_id text not null, device_id text not null,
  result text not null, created_at text not null
);
`
};
