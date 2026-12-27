import type { Store } from "../../db.ts";

const SCHEMA = `
create table if not exists deliveries (
  delivery_id text primary key not null, source_key text not null unique, request_json text not null,
  rev integer not null, version integer not null, phase text not null,
  attempt_id text not null, candidate_id text, job_id integer not null unique,
  outcome_json text, reason text, created_at integer not null, updated_at integer not null
);
create table if not exists delivery_attempts (
  attempt_id text primary key not null, delivery_id text not null, rev integer not null,
  node_id text not null, job_ref text not null unique, state text not null, candidate_id text,
  created_at integer not null, updated_at integer not null, receipt_json text
);
create table if not exists delivery_candidates (
  candidate_id text primary key not null, delivery_id text not null, rev integer not null,
  attempt_id text not null, snapshot_json text not null, created_at integer not null
);
`;

export function createDeliveryStore(store: Store): void {
  store.tx(() => {
    store.sqlite.run(SCHEMA);
    if (!store.get("select 1 from pragma_table_info('deliveries') where name='kind'")) {
      store.run("alter table deliveries add column kind text not null default 'review'");
    }
    if (!store.get("select 1 from pragma_table_info('delivery_attempts') where name='baseline_json'")) {
      store.run("alter table delivery_attempts add column baseline_json text");
    }
  });
}

export function createChangeStore(store: Store) {
  store.tx(() => {
    store.sqlite.run(`
    create table if not exists delivery_claims (
      node_id text not null, root text not null, delivery_id text not null, attempt_id text not null,
      primary key(node_id, root)
    );
    create table if not exists delivery_evidence (
      id integer primary key autoincrement, attempt_id text not null, candidate_id text,
      command text not null, exit_code integer, observed_at integer not null
    );
    create index if not exists delivery_evidence_attempt on delivery_evidence(attempt_id);
  `);
    if (!store.get("select 1 from pragma_table_info('delivery_evidence') where name='observed_key'")) {
      store.run("alter table delivery_evidence add column observed_key text");
    }
    if (!store.get("select 1 from pragma_table_info('delivery_attempts') where name='repair_json'")) {
      store.run("alter table delivery_attempts add column repair_json text");
    }
    if (!store.get("select 1 from pragma_table_info('delivery_attempts') where name='profile_json'")) {
      store.run("alter table delivery_attempts add column profile_json text");
    }
    if (!store.get("select 1 from pragma_table_info('delivery_attempts') where name='stop_requested'")) {
      store.run("alter table delivery_attempts add column stop_requested integer not null default 0");
    }
  });
}
